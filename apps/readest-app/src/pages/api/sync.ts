import type { NextApiRequest, NextApiResponse } from 'next';
import { NextRequest, NextResponse } from 'next/server';
import { createSupabaseClient } from '@/utils/supabase';
import { BookDataRecord } from '@/types/book';
import { transformBookConfigToDB } from '@/utils/transform';
import { transformBookNoteToDB } from '@/utils/transform';
import { transformBookToDB } from '@/utils/transform';
import { runMiddleware, corsAllMethods } from '@/utils/cors';
import { SyncData, SyncRecord, SyncResult, SyncType } from '@/libs/sync';
import { validateUserAndToken } from '@/utils/access';
import { DBBook, DBBookConfig } from '@/types/records';
import { reconcileBookBackups } from '@/integrations/learningbored/backup-state';
import { getLearningBoredPrivateBetaPolicy } from '@/integrations/learningbored/private-beta-policy';
import { newerBook } from '@/integrations/learningbored/library-merge';

const transformsToDB = {
  books: transformBookToDB,
  book_notes: transformBookNoteToDB,
  book_configs: transformBookConfigToDB,
};

const DBSyncTypeMap = {
  books: 'books',
  book_notes: 'notes',
  book_configs: 'configs',
};

type TableName = keyof typeof transformsToDB;

const SYNC_FAILURE = 'Reader sync failed.';

function syncFailure(operation: 'pull' | 'push') {
  // Database errors can include the entire failing row, including passage and note text.
  console.error(SYNC_FAILURE, operation);
  return NextResponse.json({ error: SYNC_FAILURE }, { status: 500 });
}

export async function GET(req: NextRequest) {
  const { user, token } = await validateUserAndToken(req.headers.get('authorization'));
  if (!user || !token) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 403 });
  }
  const supabase = createSupabaseClient(token);

  const { searchParams } = new URL(req.url);
  const sinceParam = searchParams.get('since');
  const typeParam = searchParams.get('type') as SyncType | undefined;
  const bookParam = searchParams.get('book');
  const metaHashParam = searchParams.get('meta_hash');

  if (!sinceParam) {
    return NextResponse.json({ error: '"since" query parameter is required' }, { status: 400 });
  }

  const since = new Date(Number(sinceParam));
  if (isNaN(since.getTime())) {
    return NextResponse.json({ error: 'Invalid "since" timestamp' }, { status: 400 });
  }

  const sinceIso = since.toISOString();

  try {
    const results: SyncResult = { books: [], configs: [], notes: [] };

    const queryTables = async (table: TableName, dedupeKeys?: (keyof BookDataRecord)[]) => {
      const PAGE_SIZE = 1000;
      // Another row can advance the shared cursor beyond a later deletion.
      // Reconcile removals on every private pull, still scoped to the owner/book.
      const replayRemovals = table !== 'book_configs' && getLearningBoredPrivateBetaPolicy().active;
      const removed = replayRemovals ? 'deleted_at.not.is.null' : `deleted_at.gt.${sinceIso}`;
      let allRecords: SyncRecord[] = [];
      let offset = 0;
      let hasMore = true;

      while (hasMore) {
        let query = supabase
          .from(table)
          .select('*')
          .eq('user_id', user.id)
          .range(offset, offset + PAGE_SIZE - 1);

        if (bookParam && metaHashParam) {
          query = query.or(`book_hash.eq.${bookParam},meta_hash.eq.${metaHashParam}`);
        } else if (bookParam) {
          query = query.eq('book_hash', bookParam);
        } else if (metaHashParam) {
          query = query.eq('meta_hash', metaHashParam);
        }

        query = query.or(`updated_at.gt.${sinceIso},${removed}`);
        query = query.order('updated_at', { ascending: false });
        if (replayRemovals) {
          // Stable page boundaries when several records have the same timestamp.
          query = query.order('book_hash');
          if (table === 'book_notes') query = query.order('id');
        }

        const { data, error } = await query;
        if (error) throw new Error(SYNC_FAILURE);

        if (data && data.length > 0) {
          allRecords = allRecords.concat(data);
          offset += PAGE_SIZE;
          hasMore = data.length === PAGE_SIZE;
        } else {
          hasMore = false;
        }
      }

      let records = allRecords;
      if (dedupeKeys && dedupeKeys.length > 0) {
        const seen = new Set<string>();
        records = records.filter((rec) => {
          const key = dedupeKeys
            .map((k) => rec[k])
            .filter(Boolean)
            .join('|');
          if (key && seen.has(key)) {
            return false;
          } else {
            seen.add(key);
            return true;
          }
        });
      }
      results[DBSyncTypeMap[table] as SyncType] = records || [];
    };

    if (!typeParam || typeParam === 'books') {
      await queryTables('books');
      await reconcileBookBackups(supabase, user.id, results.books ?? []);
      // TODO: Remove this hotfix for the initial race condition for books sync
      if (results.books?.length === 0 && since.getTime() < 1000) {
        const dummyHash = '00000000000000000000000000000000';
        const now = Date.now();
        results.books.push({
          user_id: user.id,
          id: dummyHash,
          book_hash: dummyHash,
          deleted_at: now,
          updated_at: now,

          hash: dummyHash,
          title: 'Dummy Book',
          format: 'EPUB',
          author: '',
          createdAt: now,
          updatedAt: now,
          deletedAt: now,
        });
      }
    }
    if (!typeParam || typeParam === 'configs') {
      await queryTables('book_configs');
    }
    if (!typeParam || typeParam === 'notes') {
      await queryTables('book_notes', ['id']);
    }

    const response = NextResponse.json(results, { status: 200 });
    response.headers.set('Cache-Control', 'no-store');
    response.headers.set('Pragma', 'no-cache');
    response.headers.delete('ETag');
    return response;
  } catch {
    return syncFailure('pull');
  }
}

export async function POST(req: NextRequest) {
  const { user, token } = await validateUserAndToken(req.headers.get('authorization'));
  if (!user || !token) {
    return NextResponse.json({ error: 'Not authenticated' }, { status: 403 });
  }
  const supabase = createSupabaseClient(token);
  const body = await req.json();
  const { books = [], configs = [], notes = [] } = body as SyncData;

  const BATCH_SIZE = 100;
  const upsertRecords = async (
    table: TableName,
    primaryKeys: (keyof BookDataRecord)[],
    records: BookDataRecord[],
  ) => {
    if (records.length === 0) return { data: [] };

    const allAuthoritativeRecords: BookDataRecord[] = [];
    const privateSync = getLearningBoredPrivateBetaPolicy().active;
    const privateBooks = table === 'books' && privateSync;
    const privateNotes = table === 'book_notes' && privateSync;

    // Process in batches
    for (let i = 0; i < records.length; i += BATCH_SIZE) {
      const batch = records.slice(i, i + BATCH_SIZE);

      // Transform all records to DB format
      const dbRecords = batch.map((rec) => {
        const dbRec = transformsToDB[table](rec, user.id);
        rec.user_id = user.id;
        rec.book_hash = dbRec.book_hash;
        return { original: rec, db: dbRec };
      });

      // Build match conditions for batch
      const matchConditions = dbRecords.map(({ original }) => {
        const conditions: Record<string, string | number> = { user_id: user.id };
        for (const pk of primaryKeys) {
          conditions[pk] = original[pk]!;
        }
        return conditions;
      });

      // Fetch existing records for this batch
      const orConditions = matchConditions
        .map((cond) => {
          const parts = Object.entries(cond).map(([key, val]) => `${key}.eq.${val}`);
          return `and(${parts.join(',')})`;
        })
        .join(',');

      const { data: serverRecords, error: fetchError } = await supabase
        .from(table)
        .select()
        .or(orConditions);

      if (fetchError) {
        return { error: true };
      }
      if (table === 'books') {
        await reconcileBookBackups(supabase, user.id, [
          ...dbRecords.map(({ db }) => db),
          ...(serverRecords ?? []),
        ]);
      }

      // Create lookup map
      const serverRecordsMap = new Map<string, BookDataRecord>();
      (serverRecords || []).forEach((record) => {
        const key = primaryKeys.map((pk) => record[pk]).join('|');
        serverRecordsMap.set(key, record);
      });

      // Separate into inserts and updates
      const toInsert: (DBBook | DBBookConfig | DBBookConfig)[] = [];
      const toUpdate: (DBBook | DBBookConfig | DBBookConfig)[] = [];
      const batchAuthoritativeRecords: BookDataRecord[] = [];

      for (const { original, db: dbRec } of dbRecords) {
        const key = primaryKeys.map((pk) => original[pk]).join('|');
        const serverData = serverRecordsMap.get(key);

        if (!serverData) {
          dbRec.updated_at = new Date().toISOString();
          toInsert.push(dbRec);
        } else {
          const clientUpdatedAt = dbRec.updated_at ? new Date(dbRec.updated_at).getTime() : 0;
          const serverUpdatedAt = serverData.updated_at
            ? new Date(serverData.updated_at).getTime()
            : 0;
          const clientDeletedAt = dbRec.deleted_at ? new Date(dbRec.deleted_at).getTime() : 0;
          const serverDeletedAt = serverData.deleted_at
            ? new Date(serverData.deleted_at).getTime()
            : 0;
          if (privateBooks) {
            const created =
              'created_at' in serverData && typeof serverData.created_at === 'string'
                ? new Date(serverData.created_at).getTime()
                : undefined;
            // The generic transform defaults missing creation dates to now.
            // A missing date is never evidence of a deliberate reimport.
            const imported =
              'createdAt' in original && typeof original.createdAt === 'number'
                ? original.createdAt
                : undefined;
            if (
              !newerBook(
                { createdAt: created, updatedAt: serverUpdatedAt, deletedAt: serverDeletedAt },
                { createdAt: imported, updatedAt: clientUpdatedAt, deletedAt: clientDeletedAt },
                false,
              )
            ) {
              batchAuthoritativeRecords.push(serverData);
              continue;
            }
            if (!imported && created) dbRec.created_at = new Date(created).toISOString();
          }
          // A deleted private note ID stays retired. A deliberately re-added
          // bookmark has a new ID, even at the exact same reading position.
          if (
            privateNotes &&
            (serverDeletedAt || (!clientDeletedAt && clientUpdatedAt <= serverUpdatedAt))
          ) {
            batchAuthoritativeRecords.push(serverData);
            continue;
          }
          if (privateBooks || privateNotes) {
            // An offline removal can beat a later page turn. Other devices may
            // already have advanced their incremental cursor past both times.
            if (Boolean(clientDeletedAt) !== Boolean(serverDeletedAt)) {
              dbRec.updated_at = new Date(
                Math.max(Date.now(), serverUpdatedAt + 1, clientUpdatedAt),
              ).toISOString();
            }
            // Do not upsert over a removal that committed after the initial read.
            let query = supabase
              .from(table)
              .update(dbRec)
              .eq('user_id', user.id)
              .eq('book_hash', dbRec.book_hash);
            if (privateNotes) query = query.eq('id', original.id);
            query = serverData.deleted_at
              ? query.eq('deleted_at', serverData.deleted_at)
              : query.is('deleted_at', null);
            query =
              serverData.updated_at == null
                ? query.is('updated_at', null)
                : query.eq('updated_at', serverData.updated_at);
            const { data, error } = await query.select();
            if (error || data?.length !== 1) return { error: true };
            batchAuthoritativeRecords.push(data[0]);
            continue;
          }
          const clientIsNewer =
            clientDeletedAt > serverDeletedAt || clientUpdatedAt > serverUpdatedAt;

          if (clientIsNewer) {
            toUpdate.push(dbRec);
          } else {
            batchAuthoritativeRecords.push(serverData);
          }
        }
      }

      // Batch insert
      if (toInsert.length > 0) {
        const { data: inserted, error: insertError } = await supabase
          .from(table)
          .insert(toInsert)
          .select();

        if (insertError) {
          return { error: true };
        }
        batchAuthoritativeRecords.push(...(inserted || []));
      }

      // Batch upsert
      if (toUpdate.length > 0) {
        const { data: updated, error: updateError } = await supabase
          .from(table)
          .upsert(toUpdate, {
            onConflict: ['user_id', ...primaryKeys].join(','),
          })
          .select();

        if (updateError) {
          return { error: true };
        }
        batchAuthoritativeRecords.push(...(updated || []));
      }

      allAuthoritativeRecords.push(...batchAuthoritativeRecords);
    }

    return { data: allAuthoritativeRecords };
  };

  try {
    const [booksResult, configsResult, notesResult] = await Promise.all([
      upsertRecords('books', ['book_hash'], books as BookDataRecord[]),
      upsertRecords('book_configs', ['book_hash'], configs as BookDataRecord[]),
      upsertRecords('book_notes', ['book_hash', 'id'], notes as BookDataRecord[]),
    ]);

    if (booksResult.error || configsResult.error || notesResult.error) return syncFailure('push');

    return NextResponse.json(
      {
        books: booksResult?.data || [],
        configs: configsResult?.data || [],
        notes: notesResult?.data || [],
      },
      { status: 200 },
    );
  } catch {
    return syncFailure('push');
  }
}

const handler = async (req: NextApiRequest, res: NextApiResponse) => {
  if (!req.url) {
    return res.status(400).json({ error: 'Invalid request URL' });
  }

  try {
    const protocol = process.env['PROTOCOL'] || 'http';
    const host = process.env['HOST'] || 'localhost:3000';
    const url = new URL(req.url, `${protocol}://${host}`);
    await runMiddleware(req, res, corsAllMethods);

    let response: Response;

    if (req.method === 'GET') {
      const nextReq = new NextRequest(url.toString(), {
        headers: new Headers(req.headers as Record<string, string>),
        method: 'GET',
      });
      response = await GET(nextReq);
    } else if (req.method === 'POST') {
      const nextReq = new NextRequest(url.toString(), {
        headers: new Headers(req.headers as Record<string, string>),
        method: 'POST',
        body: JSON.stringify(req.body), // Ensure the body is a string
      });
      response = await POST(nextReq);
    } else {
      res.setHeader('Allow', ['GET', 'POST']);
      return res.status(405).json({ error: 'Method Not Allowed' });
    }

    res.status(response.status);

    response.headers.forEach((value, key) => {
      res.setHeader(key, value);
    });

    const arrayBuffer = await response.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    res.send(buffer);
  } catch {
    console.error(SYNC_FAILURE);
    res.status(500).json({ error: SYNC_FAILURE });
  }
};

export default handler;
