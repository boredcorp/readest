import type {
  LearningBoredBlueprint,
  LearningBoredBoardComprehension,
  LearningBoredBoardResult,
  LearningBoredClient,
  LearningBoredDocumentSummary,
  LearningBoredFigureRegenerationSnapshot,
  LearningBoredMasteryResult,
  LearningBoredReadinessResult,
} from '../client';
import type { LearningBoredCapturedPassage } from '../types';
import type { LearningBoredPreviewTheme } from './contract';

export const LEARNINGBORED_PREVIEW_PASSAGE_TEXT =
  'Water enters a fictional settling chamber. A calming zone slows the flow, so denser particles sink while clarified water leaves through an upper outlet.';

const contextPrefix = 'The training note says: ';
const contextSuffix = ' The chamber is generic and unbranded.';

export const LEARNINGBORED_PREVIEW_PASSAGE: LearningBoredCapturedPassage = {
  bookId: 'preview-reader-waterworks',
  selectedText: LEARNINGBORED_PREVIEW_PASSAGE_TEXT,
  surroundingContext: `${contextPrefix}${LEARNINGBORED_PREVIEW_PASSAGE_TEXT}${contextSuffix}`,
  contextOffset: contextPrefix.length,
  chapter: 'A fictional waterworks lesson',
  location: {
    version: 1,
    kind: 'cfi',
    bookId: 'preview-reader-waterworks',
    cfi: 'epubcfi(/6/4!/4/2/2:0)',
    pageIndex: 6,
    sectionHref: 'chapter-2.xhtml',
    pageLabel: '17',
  },
};

const chamberLabels = [
  {
    id: 'preview-label-inlet',
    text: 'Inlet',
    description: 'Water enters the chamber.',
    at: { x: 0.15, y: 0.42 },
    provenance: 'anchored',
    sourceSpan: { sourceStart: 0, sourceEnd: 42 },
  },
  {
    id: 'preview-label-settling',
    text: 'Settling region',
    description: 'Denser particles move downward.',
    at: { x: 0.5, y: 0.56 },
    provenance: 'anchored',
    sourceSpan: { sourceStart: 77, sourceEnd: 98 },
  },
  {
    id: 'preview-label-outlet',
    text: 'Upper outlet',
    description: 'Clarified water leaves.',
    at: { x: 0.85, y: 0.32 },
    provenance: 'anchored',
    sourceSpan: { sourceStart: 105, sourceEnd: LEARNINGBORED_PREVIEW_PASSAGE_TEXT.length },
  },
] satisfies LearningBoredBoardResult['figures'][number]['labels'];

const suspendedParticles = [
  [13, 81, 2],
  [30, 71, 2.5],
  [71, 80, 2],
  [83, 91, 2.5],
  [96, 65, 2.5],
  [106, 86, 3],
  [112, 99, 2],
  [94, 110, 2],
  [104, 119, 3.2],
  [125, 92, 3],
  [136, 77, 2.5],
  [147, 103, 2],
  [153, 114, 3.6],
  [166, 86, 2],
  [169, 127, 2.8],
  [187, 120, 2.2],
  [201, 88, 2.5],
  [198, 104, 2],
  [216, 112, 3.2],
  [234, 93, 2],
  [230, 129, 2.8],
  [249, 119, 2.3],
];

const settledParticles = [
  [83, 151],
  [98, 147],
  [115, 145],
  [127, 148],
  [138, 142],
  [149, 151],
  [156, 144],
  [173, 149],
  [180, 143],
  [201, 148],
  [215, 144],
  [225, 149],
  [243, 148],
  [265, 152],
];

// The drawing and its numbered overlays share a single 360 × 180 coordinate space.
// Keep the labels outside the scaled artwork so they remain native-size vector text.
function chamberDiagram(x: number, y: number, width: number, projection = false) {
  const scale = width / 360;
  const fontSize = width === 360 ? 13 : 18;
  const radius = width === 360 ? 11 : 16;
  const markers = chamberLabels
    .map(({ at, text, sourceSpan }, index) => {
      const cx = Math.round(at.x * width);
      const cy = Math.round((at.y * width) / 2);
      const start = index === 1 ? 43 : sourceSpan.sourceStart;
      const source = projection
        ? ''
        : `data-source-start="${start}" data-source-end="${sourceSpan.sourceEnd}" tabindex="0"`;
      const heading = index === 1 ? 'Calming zone' : text;
      return `<g data-callout-index="${index + 1}" aria-label="${index === 1 ? 'Calming zone and settling region' : text}" ${source}
        font-size="${fontSize}" font-weight="700" fill="var(--lb-board-ink)" text-anchor="middle">
      <circle cx="${cx}" cy="${cy}" r="${radius}" fill="var(--lb-board-figure-label-plate)"
        stroke="var(--lb-board-figure-marker)" stroke-width="2"/>
      <text x="${cx}" y="${cy + Math.round(fontSize * 0.34)}">${index + 1}</text>
      <text x="${cx}" y="${Math.round(20 * scale)}">${heading}</text>
    </g>`;
    })
    .join('');

  return `<g data-figure-id="preview-figure-settling-chamber" transform="translate(${x} ${y})"
    font-family="var(--lb-board-font-family)">
    <g transform="scale(${scale})" stroke-linecap="round" stroke-linejoin="round">
      <rect width="360" height="180" fill="var(--lb-board-figure-surface)" />
      <path d="M54 31V157H306V31" fill="var(--lb-board-figure-label-plate)"/>
      <g fill="var(--lb-board-group-color-1)">
        <path d="M4 66H54V45Q69 41 84 45T114 45T144 45T174 45T204 45T234 45T264 45T294 45H306V48H356V68H306V157H54V86H4Z" fill-opacity=".12"/>
        <path d="M54 45Q69 41 84 45T114 45T144 45T174 45T204 45T234 45T264 45T294 45H306"
          fill="none" stroke="var(--lb-board-group-color-1)" stroke-width="1.8"/>
      </g>
      <g fill="var(--lb-board-group-color-2)">
        <path d="M54 151Q95 146 117 141T174 139T226 142T306 154V157H54Z" fill-opacity=".32"/>
        ${suspendedParticles.map(([px, py, r]) => `<circle cx="${px}" cy="${py}" r="${r}"/>`).join('')}
        ${settledParticles.map(([px, py]) => `<circle cx="${px}" cy="${py}" r="2.6"/>`).join('')}
      </g>
      <g stroke="var(--lb-board-figure-leader)" stroke-width="3" fill="none">
        <path d="M54 31V66H4M4 86H54V157H306V68H356M356 48H306V31"/>
        <path d="M8 66V86M352 48V68" stroke-width="1.5"/>
      </g>
      <g stroke="var(--lb-board-group-color-1)" stroke-width="2.6" fill="none">
        <path d="M15 76H36M30 71L36 76L30 81M71 75Q98 74 119 80M113 73L119 80L110 84"/>
        <path d="M132 85Q151 90 170 79T214 68Q231 68 247 62" stroke-width="2" stroke-dasharray="4 6"/>
        <path d="M203 63L214 68L205 74M256 60Q273 57 289 58M282 53L289 58L282 63M323 58H343M337 53L343 58L337 63"/>
      </g>
      <path d="M125 100V131M120 125L125 131L130 125M179 117V134M174 128L179 134L184 128M216 85V103M211 97L216 103L221 97"
        fill="none" stroke="var(--lb-board-group-color-2)" stroke-width="2.4"/>
    </g>
    ${markers}
  </g>`;
}

export const LEARNINGBORED_PREVIEW_FIGURE_PROJECTION = `<svg xmlns="http://www.w3.org/2000/svg"
  aria-hidden="true" data-figure-projection="preview-figure-settling-chamber" focusable="false"
  viewBox="0 0 760 520" width="760" height="520">
  <g data-node-id="preview-node-figure">
    <rect fill="var(--lb-board-figure-surface)" height="520" width="760"/>
    ${chamberDiagram(20, 20, 720, true)}
    ${chamberLabels
      .map(
        (label, index) => `<g data-legend-for="${label.id}">
      <text fill="var(--lb-board-ink)" font-family="var(--lb-board-font-family)" font-size="17" x="32" y="${420 + 34 * index}">
        <tspan font-weight="700">${index + 1} ${label.text}</tspan><tspan dx="8">— ${label.description}</tspan>
      </text>
    </g>`,
      )
      .join('')}
  </g></svg>`;

const upperOutletProjection = `<svg xmlns="http://www.w3.org/2000/svg" aria-hidden="true" data-figure-projection="preview-figure-upper-outlet" focusable="false" viewBox="0 0 640 400" width="640" height="400"><rect fill="var(--lb-board-figure-surface)" height="400" width="640"/><path d="M84 290V86H492V154H572" fill="none" stroke="var(--lb-board-figure-leader)" stroke-width="18"/><path d="M488 154H592" fill="none" stroke="var(--lb-board-anchor)" stroke-width="8"/><circle cx="488" cy="154" fill="var(--lb-board-figure-label-plate)" r="22" stroke="var(--lb-board-figure-marker)" stroke-width="3"/><text fill="var(--lb-board-ink)" font-family="var(--lb-board-font-family)" font-size="18" font-weight="700" text-anchor="middle" x="488" y="161">1</text><text fill="var(--lb-board-ink)" font-family="var(--lb-board-font-family)" font-size="19" font-weight="700" x="44" y="342">1 Upper outlet — clarified water leaves above the settling region.</text></svg>`;

export const LEARNINGBORED_PREVIEW_SECOND_FIGURE: LearningBoredBoardResult['figures'][number] = {
  id: 'preview-figure-upper-outlet',
  nodeId: 'preview-node-figure',
  description: 'A generic detail view places the upper outlet above the chamber settling region.',
  caption: 'Illustrative, generic upper-outlet detail.',
  imageUrl: 'fixture-private://preview-figure-upper-outlet',
  provenance: 'anchored',
  sourceSpan: { sourceStart: 74, sourceEnd: LEARNINGBORED_PREVIEW_PASSAGE_TEXT.length },
  labels: [
    {
      id: 'preview-label-upper-outlet-detail',
      text: 'Upper outlet',
      description: 'Clarified water leaves above the settling region.',
      at: { x: 0.76, y: 0.38 },
      provenance: 'anchored',
      sourceSpan: { sourceStart: 105, sourceEnd: LEARNINGBORED_PREVIEW_PASSAGE_TEXT.length },
    },
  ],
  projectionSvg: upperOutletProjection,
  failed: false,
};

const canonicalBoardSvg = `<svg xmlns="http://www.w3.org/2000/svg" aria-labelledby="preview-board-title preview-board-description" data-board-theme-source="miura-deployment-light-v1" role="img" viewBox="0 0 920 680" width="920" height="680"><title id="preview-board-title">How the fictional settling chamber separates particles</title><desc id="preview-board-description">A process Board with an inlet, calming zone, settling Figure, and upper outlet. Its complete text outline follows the visual.</desc><rect fill="var(--lb-board-canvas)" height="680" width="920"/><g aria-label="Water enters" data-source-start="0" data-source-end="42" tabindex="0"><rect fill="var(--lb-board-node-surface)" height="108" rx="10" stroke="var(--lb-board-node-border)" x="52" y="58" width="240"/><text fill="var(--lb-board-ink)" font-family="var(--lb-board-font-family)" font-size="24" font-weight="700" x="76" y="108">Water enters</text><text fill="var(--lb-board-secondary-ink)" font-family="var(--lb-board-font-family)" font-size="17" x="76" y="139">through the inlet</text></g><path d="M292 112H366" fill="none" marker-end="url(#preview-arrow)" stroke="var(--lb-board-secondary-ink)" stroke-width="3"/><defs><marker id="preview-arrow" markerHeight="8" markerWidth="8" orient="auto" refX="7" refY="4"><path d="M0 0L8 4L0 8Z" fill="var(--lb-board-secondary-ink)"/></marker></defs><g aria-label="Calming zone" data-source-start="43" data-source-end="72" tabindex="0"><rect fill="var(--lb-board-node-surface)" height="108" rx="10" stroke="var(--lb-board-anchor)" x="366" y="58" width="240"/><text fill="var(--lb-board-ink)" font-family="var(--lb-board-font-family)" font-size="24" font-weight="700" x="390" y="108">Calming zone</text><text fill="var(--lb-board-secondary-ink)" font-family="var(--lb-board-font-family)" font-size="17" x="390" y="139">slows the flow</text></g><path d="M606 112H680" fill="none" marker-end="url(#preview-arrow)" stroke="var(--lb-board-secondary-ink)" stroke-width="3"/><g aria-label="Clarified water leaves" data-source-start="105" data-source-end="152" tabindex="0"><rect fill="var(--lb-board-node-surface)" height="108" rx="10" stroke="var(--lb-board-node-border)" x="680" y="58" width="190"/><text fill="var(--lb-board-ink)" font-family="var(--lb-board-font-family)" font-size="21" font-weight="700" x="704" y="103">Clarified water</text><text fill="var(--lb-board-secondary-ink)" font-family="var(--lb-board-font-family)" font-size="17" x="704" y="137">leaves above</text></g><g aria-label="Settling chamber Figure" data-source-start="0" data-source-end="152" tabindex="0"><rect fill="var(--lb-board-figure-surface)" height="330" rx="10" stroke="var(--lb-board-node-border)" x="52" y="214" width="818"/>${chamberDiagram(217, 238, 488)}<text fill="var(--lb-board-secondary-ink)" font-family="var(--lb-board-font-family)" font-size="17" x="76" y="518">Illustrative, generic settling chamber</text></g><g data-provenance="scaffold"><rect fill="var(--lb-board-scaffold-surface)" height="76" rx="10" stroke="var(--lb-board-scaffold-border)" stroke-dasharray="8 6" x="196" y="574" width="528"/><text fill="var(--lb-board-ink)" font-family="var(--lb-board-font-family)" font-size="18" font-weight="700" x="220" y="607">Added to help · restatement</text><text fill="var(--lb-board-secondary-ink)" font-family="var(--lb-board-font-family)" font-size="16" x="220" y="632">Slower water gives denser particles time to sink.</text></g></svg>`;

// Match the native width of a linear Board. Keep the wide fixture for keyboard panning.
const compactBoardSvg = `<svg xmlns="http://www.w3.org/2000/svg" role="img"
  aria-labelledby="preview-title preview-description" data-board-theme-source="miura-deployment-light-v1"
  viewBox="0 0 360 366" width="360" height="366" font-family="var(--lb-board-font-family)">
  <title id="preview-title">Flow through a settling chamber</title>
  <desc id="preview-description">Water slows in the chamber. Dense particles sink and clearer water leaves above them.</desc>
  <g aria-label="Settling chamber Figure" data-source-start="0" data-source-end="${LEARNINGBORED_PREVIEW_PASSAGE_TEXT.length}" tabindex="0">
    ${chamberDiagram(0, 0, 360)}
    <text fill="var(--lb-board-secondary-ink)" font-size="13" x="16" y="200">Illustrative, generic settling chamber</text>
  </g>
  <g aria-label="Water enters" data-source-start="0" data-source-end="42" tabindex="0">
    <text fill="var(--lb-board-ink)" font-size="15" font-weight="700" x="16" y="229">1. Water enters the chamber.</text>
  </g>
  <g aria-label="Calming zone" data-source-start="43" data-source-end="98" tabindex="0">
    <text fill="var(--lb-board-ink)" font-size="15" x="16" y="254">2. The flow slows. Denser particles sink.</text>
  </g>
  <g aria-label="Clarified water leaves" data-source-start="105" data-source-end="${LEARNINGBORED_PREVIEW_PASSAGE_TEXT.length}" tabindex="0">
    <text fill="var(--lb-board-ink)" font-size="15" x="16" y="279">3. Clear water leaves through the upper outlet.</text>
  </g>
  <g data-provenance="scaffold"><rect x="10" y="295" width="340" height="62" rx="8"
    stroke="var(--lb-board-scaffold-border)" fill="var(--lb-board-scaffold-surface)" stroke-dasharray="6 4"/>
    <text fill="var(--lb-board-ink)" font-size="14" font-weight="700" x="20" y="319">Added to help · restatement</text>
    <text fill="var(--lb-board-ink)" font-size="14" x="20" y="342">Slower flow gives particles more time to sink.</text>
  </g></svg>`;

const previewThemeIds: Record<LearningBoredPreviewTheme, string> = {
  light: 'miura-deployment-light-v1',
  dark: 'miura-deployment-dark-v1',
  eink: 'miura-deployment-eink-v1',
};

export function getLearningBoredPreviewBoard(
  theme: LearningBoredPreviewTheme,
  kind: LearningBoredBoardResult['kind'] = 'process_flow',
): LearningBoredBoardResult {
  const themeId = previewThemeIds[theme];
  const svg = (kind === 'process_flow' ? compactBoardSvg : canonicalBoardSvg).replace(
    'data-board-theme-source="miura-deployment-light-v1"',
    `data-board-theme-source="${themeId}"`,
  );
  return {
    ...LEARNINGBORED_PREVIEW_BOARD,
    kind,
    svg,
    svgWithoutScaffold: svg.replace(
      /<g data-provenance="scaffold">[\s\S]*?<\/g><\/svg>$/u,
      '</svg>',
    ),
  };
}

export const LEARNINGBORED_PREVIEW_BOARD: LearningBoredBoardResult = {
  id: 'preview-board-settling-chamber',
  documentId: 'preview-waterworks',
  kind: 'process_flow',
  title: 'How the fictional settling chamber separates particles',
  titleSourceSpan: { sourceStart: 0, sourceEnd: LEARNINGBORED_PREVIEW_PASSAGE_TEXT.length },
  svg: canonicalBoardSvg,
  svgWithoutScaffold: canonicalBoardSvg.replace(
    /<g data-provenance="scaffold">[\s\S]*?<\/g><\/svg>$/u,
    '</svg>',
  ),
  outline: [
    {
      id: 'preview-node-inlet',
      kind: 'content',
      label: 'Water enters',
      description: 'Water enters the fictional chamber through an inlet.',
      provenance: 'anchored',
      sourceSpan: { sourceStart: 0, sourceEnd: 42 },
    },
    {
      id: 'preview-node-calming-zone',
      kind: 'content',
      label: 'Calming zone',
      description: 'The passage names a calming zone but does not define its construction.',
      provenance: 'anchored',
      sourceSpan: { sourceStart: 43, sourceEnd: 72 },
      undefined: true,
      undefinedConceptIds: ['preview-concept-calming-zone'],
    },
    {
      id: 'preview-node-figure',
      kind: 'figure',
      label: 'Settling chamber Figure',
      description:
        'A generic chamber receives water at one side, lets denser particles settle, and releases clarified water from an upper outlet.',
      provenance: 'anchored',
      sourceSpan: { sourceStart: 0, sourceEnd: LEARNINGBORED_PREVIEW_PASSAGE_TEXT.length },
      caption: 'Illustrative, generic settling chamber.',
      labels: chamberLabels,
    },
    {
      id: 'preview-node-restatement',
      kind: 'content',
      label: 'A slower path gives particles time to sink',
      description:
        'This plainer restatement was added by LearningBored, not copied from the passage.',
      provenance: 'scaffold',
      scaffoldForm: 'restatement',
    },
    {
      id: 'relationship:preview-flow',
      kind: 'relationship',
      label: 'Calming zone → settling region',
      description: 'Slower flow allows denser particles to move downward.',
      provenance: 'anchored',
      sourceSpan: { sourceStart: 43, sourceEnd: 98 },
    },
  ],
  figures: [
    {
      id: 'preview-figure-settling-chamber',
      nodeId: 'preview-node-figure',
      description:
        'A generic chamber receives water at one side, lets denser particles settle, and releases clarified water from an upper outlet.',
      caption: 'Illustrative, generic settling chamber.',
      imageUrl: 'fixture-private://preview-figure-settling-chamber',
      provenance: 'anchored',
      sourceSpan: { sourceStart: 0, sourceEnd: LEARNINGBORED_PREVIEW_PASSAGE_TEXT.length },
      labels: chamberLabels,
      projectionSvg: LEARNINGBORED_PREVIEW_FIGURE_PROJECTION,
      failed: false,
    },
  ],
  recallQuestions: [
    {
      id: 'preview-recall-order',
      kind: 'ordering',
      question: 'What happens after the fictional chamber slows the water?',
    },
  ],
};

export const LEARNINGBORED_PREVIEW_FIGURE_REPLACEMENT: Record<
  'queued' | 'completed' | 'failed',
  LearningBoredFigureRegenerationSnapshot
> = {
  queued: {
    id: 'preview-figure-regeneration',
    boardId: LEARNINGBORED_PREVIEW_BOARD.id,
    nodeId: 'preview-node-figure',
    clientRequestId: 'preview-client-request',
    issue: 'unclear',
    status: 'illustrating',
    chalkCost: 1,
    failureReason: null,
    refundConfirmed: false,
  },
  completed: {
    id: 'preview-figure-regeneration',
    boardId: LEARNINGBORED_PREVIEW_BOARD.id,
    nodeId: 'preview-node-figure',
    clientRequestId: 'preview-client-request',
    issue: 'unclear',
    status: 'completed',
    chalkCost: 1,
    failureReason: null,
    refundConfirmed: false,
  },
  failed: {
    id: 'preview-figure-regeneration',
    boardId: LEARNINGBORED_PREVIEW_BOARD.id,
    nodeId: 'preview-node-figure',
    clientRequestId: 'preview-client-request',
    issue: 'unclear',
    status: 'failed',
    chalkCost: 1,
    failureReason: 'The candidate Figure did not pass the depiction checks.',
    refundConfirmed: true,
  },
};

export const LEARNINGBORED_PREVIEW_COMPREHENSION: Record<
  'unanswered' | 'breakthrough' | 'stillUnclear',
  LearningBoredBoardComprehension
> = {
  unanswered: {
    boardId: LEARNINGBORED_PREVIEW_BOARD.id,
    passageId: 'preview-passage-settling-chamber',
    status: 'unanswered',
    outcome: null,
    feedbackId: null,
    respondedAt: null,
  },
  breakthrough: {
    boardId: LEARNINGBORED_PREVIEW_BOARD.id,
    passageId: 'preview-passage-settling-chamber',
    status: 'answered',
    outcome: 'breakthrough',
    feedbackId: 'preview-feedback-breakthrough',
    respondedAt: '2026-08-12T08:30:00.000Z',
  },
  stillUnclear: {
    boardId: LEARNINGBORED_PREVIEW_BOARD.id,
    passageId: 'preview-passage-settling-chamber',
    status: 'answered',
    outcome: 'still_unclear',
    feedbackId: 'preview-feedback-still-unclear',
    respondedAt: '2026-08-12T08:30:00.000Z',
  },
};

export const LEARNINGBORED_PREVIEW_PROGRESS_MASTERY: LearningBoredMasteryResult = {
  documentId: 'preview-waterworks',
  concepts: [
    {
      conceptId: 'preview-concept-settling',
      name: 'Settling sequence',
      score: 0.728,
      tier: 'lapsed',
      itemCount: 3,
      dueCount: 2,
      lastReviewedAt: '2026-08-10T08:30:00.000Z',
      boardIds: [LEARNINGBORED_PREVIEW_BOARD.id],
      dueItemIds: ['preview-recall-one', 'preview-recall-two'],
    },
    {
      conceptId: 'preview-concept-calming',
      name: 'Calming zone',
      score: 0.814,
      tier: 'learning',
      itemCount: 2,
      dueCount: 1,
      lastReviewedAt: '2026-08-11T09:10:00.000Z',
      boardIds: [LEARNINGBORED_PREVIEW_BOARD.id],
      dueItemIds: ['preview-recall-calming'],
    },
    {
      conceptId: 'preview-concept-outlet',
      name: 'Outlet position',
      score: null,
      tier: 'new',
      itemCount: 1,
      dueCount: 1,
      lastReviewedAt: null,
      boardIds: [LEARNINGBORED_PREVIEW_BOARD.id],
      dueItemIds: ['preview-recall-outlet'],
    },
    {
      conceptId: 'preview-concept-inlet',
      name: 'Inlet path',
      score: 0.944,
      tier: 'retained',
      itemCount: 2,
      dueCount: 0,
      lastReviewedAt: '2026-08-12T07:20:00.000Z',
      boardIds: [LEARNINGBORED_PREVIEW_BOARD.id],
      dueItemIds: [],
    },
  ],
  summary: { new: 1, learning: 1, retained: 1, lapsed: 1 },
  computedAt: '2026-08-12T08:30:00.000Z',
  derivationVersion: '1.0.0',
};

export const LEARNINGBORED_PREVIEW_PROGRESS_DOCUMENT: LearningBoredDocumentSummary = {
  id: 'preview-waterworks',
  title: 'Maps of the Imaginary Waterworks',
  author: 'Mira Vale',
  format: 'EPUB',
  sourceType: 'sample',
  readerBookId: 'preview-reader-waterworks',
  pageCount: 184,
  blueprintId: null,
  boardCount: 4,
  recallItemCount: 12,
  dueCount: 5,
  lastOpenedAt: '2026-08-12T08:15:00.000Z',
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: '2026-08-12T08:15:00.000Z',
};

export const LEARNINGBORED_PREVIEW_BLUEPRINT: LearningBoredBlueprint = {
  id: 'preview-blueprint-waterworks',
  name: 'Fictional Waterworks Operator',
  examCode: 'SAMPLE-200',
  objectives: [
    {
      id: 'preview-objective-flow',
      code: '1.0',
      title: 'Trace the treatment flow',
      weighting: 0.7,
      parentId: null,
      parentCode: null,
      sortOrder: 0,
    },
    {
      id: 'preview-objective-parts',
      code: '2.0',
      title: 'Locate generic chamber parts',
      weighting: 0.3,
      parentId: null,
      parentCode: null,
      sortOrder: 1,
    },
  ],
  weightingTotal: 1,
  weightingWarning: false,
  createdAt: '2026-08-01T10:00:00.000Z',
  updatedAt: '2026-08-12T08:15:00.000Z',
};

export const LEARNINGBORED_PREVIEW_READINESS: LearningBoredReadinessResult = {
  documentId: LEARNINGBORED_PREVIEW_PROGRESS_DOCUMENT.id,
  blueprintId: LEARNINGBORED_PREVIEW_BLUEPRINT.id,
  overall: 0.701,
  objectives: [
    {
      objectiveId: 'preview-objective-flow',
      code: '1.0',
      title: 'Trace the treatment flow',
      weighting: 0.7,
      readiness: 0.728,
      status: 'in_progress',
      conceptCount: 2,
      startedConceptCount: 2,
      weakestConceptIds: ['preview-concept-settling', 'preview-concept-calming'],
    },
    {
      objectiveId: 'preview-objective-parts',
      code: '2.0',
      title: 'Locate generic chamber parts',
      weighting: 0.3,
      readiness: 0.944,
      status: 'in_progress',
      conceptCount: 2,
      startedConceptCount: 1,
      weakestConceptIds: ['preview-concept-outlet'],
    },
  ],
  conceptMappings: [
    {
      conceptId: 'preview-concept-settling',
      name: 'Settling sequence',
      isManual: false,
      mappings: [
        {
          objectiveId: 'preview-objective-flow',
          confidence: 0.86,
          isManual: false,
          mappingVersion: 'preview-lexical-v1',
        },
      ],
    },
    {
      conceptId: 'preview-concept-outlet',
      name: 'Outlet position',
      isManual: false,
      mappings: [
        {
          objectiveId: 'preview-objective-parts',
          confidence: 0.78,
          isManual: false,
          mappingVersion: 'preview-lexical-v1',
        },
      ],
    },
  ],
  computedAt: '2026-08-12T08:30:00.000Z',
  derivationVersion: '1.0.0',
};

export const LEARNINGBORED_PREVIEW_READINESS_NOT_STARTED: LearningBoredReadinessResult = {
  ...LEARNINGBORED_PREVIEW_READINESS,
  overall: null,
  objectives: LEARNINGBORED_PREVIEW_READINESS.objectives.map((objective) => ({
    ...objective,
    readiness: null,
    status: 'not_started' as const,
    startedConceptCount: 0,
  })),
};

export type LearningBoredStudyPanelPreviewMode =
  | 'ready'
  | 'loading'
  | 'error'
  | 'empty'
  | 'board-error'
  | 'readiness'
  | 'readiness-not-started';

function pendingPreviewResult<T>(): Promise<T> {
  return new Promise<T>(() => undefined);
}

/** Deterministic read port for mounting the production Progress panel. */
export function createLearningBoredStudyPanelPreviewClient(
  mode: LearningBoredStudyPanelPreviewMode = 'ready',
): LearningBoredClient {
  const hasBlueprint = mode === 'readiness' || mode === 'readiness-not-started';
  const document = {
    ...LEARNINGBORED_PREVIEW_PROGRESS_DOCUMENT,
    blueprintId: hasBlueprint ? LEARNINGBORED_PREVIEW_BLUEPRINT.id : null,
  };
  const mastery =
    mode === 'empty'
      ? {
          ...LEARNINGBORED_PREVIEW_PROGRESS_MASTERY,
          concepts: [],
          summary: { new: 0, learning: 0, retained: 0, lapsed: 0 },
        }
      : LEARNINGBORED_PREVIEW_PROGRESS_MASTERY;

  return {
    getDocument: async () => {
      if (mode === 'loading') return pendingPreviewResult();
      if (mode === 'error') throw new Error('Deterministic progress read failed.');
      return document;
    },
    getDocumentMastery: async () => {
      if (mode === 'loading') return pendingPreviewResult();
      if (mode === 'error') throw new Error('Deterministic mastery read failed.');
      return mastery;
    },
    getDocumentReadiness: async () =>
      mode === 'readiness-not-started'
        ? LEARNINGBORED_PREVIEW_READINESS_NOT_STARTED
        : LEARNINGBORED_PREVIEW_READINESS,
    listBlueprints: async () => ({ blueprints: [LEARNINGBORED_PREVIEW_BLUEPRINT] }),
    getBoard: async () => {
      if (mode === 'board-error') throw new Error('Deterministic Board read failed.');
      return LEARNINGBORED_PREVIEW_BOARD;
    },
  } as unknown as LearningBoredClient;
}
