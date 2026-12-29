import { useImperativeHandle, useState, type Ref } from 'react';
import { Sparkles } from 'lucide-react';
import { useTranslation } from '@/hooks/useTranslation';
import { ScenePanelContent } from '../StoryBoredScenePanel';
import type { StoryBoredPassage } from '../types';
import { setSceneDemo } from '../scene-demo';
import { createDemoSceneClient } from './scene-client';

export interface DemoControl {
  select: (passage: StoryBoredPassage) => void;
}

interface Props {
  bookId: string;
  control: Ref<DemoControl>;
  hideLauncher: boolean;
  active: boolean;
}

// One fixture client per open book. Only the opt-in survives a reload.
export default function SceneDemo({ bookId, control, hideLauncher, active }: Props) {
  const _ = useTranslation();
  const [client] = useState(createDemoSceneClient);
  const [open, setOpen] = useState(false);
  const [revision, reset] = useState(0);
  const [passage, setPassage] = useState<StoryBoredPassage>({
    bookId,
    bookTitle: 'The Night Atlas',
    chapter: _('Chapter 5'),
    selectedText: 'Across the bridge, the last observatory shone against the stars.',
    stylePreset: 'cinematic-literary',
  });
  useImperativeHandle(
    control,
    () => ({
      select: (next) => {
        setPassage(next);
        reset((n) => n + 1);
        setOpen(true);
      },
    }),
    [],
  );

  return (
    <>
      {!open && !hideLauncher && (
        <button
          type='button'
          className='reader-scenes reader-demo-launcher btn btn-primary absolute bottom-1 left-1/2 z-20 min-h-0 -translate-x-1/2 rounded-full'
          onClick={() => {
            if (!active) setSceneDemo(true);
            setOpen(true);
          }}
        >
          <Sparkles size={16} aria-hidden='true' />
          {active ? _('Scene demo') : _('Start scene demo')}
        </button>
      )}
      {active && (
        <ScenePanelContent
          key={revision}
          connection={{ mode: 'demo', client }}
          isOpen={open}
          bookId={bookId}
          passage={passage}
          onNewPreview={() => reset((n) => n + 1)}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
