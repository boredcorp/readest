import { useId } from 'react';
import clsx from 'clsx';
import { Palette } from 'lucide-react';
import atlas from './StoryBoredScene.module.css';
import { useTranslation } from '@/hooks/useTranslation';
import type { StoryBoredPassage, StoryBoredSceneGeneration, StoryBoredStylePreset } from './types';

interface SceneComposerProps {
  passage: StoryBoredPassage | null;
  generation: StoryBoredSceneGeneration | null;
  stylePreset: StoryBoredStylePreset;
  onStyleChange: (style: StoryBoredStylePreset) => void;
  submitting: boolean;
  demo?: boolean;
  disclosureId: string;
}

export default function StoryBoredSceneComposer({
  passage,
  generation,
  stylePreset,
  onStyleChange,
  submitting,
  disclosureId,
  demo,
}: SceneComposerProps) {
  const _ = useTranslation();
  const styleId = useId();
  const styles: Record<StoryBoredStylePreset, string> = {
    'cinematic-literary': _('Cinematic literary'),
    'watercolor-illustration': _('Watercolor illustration'),
    'dark-fantasy': _('Dark fantasy'),
    'soft-storybook': _('Soft storybook'),
    'realistic-concept-art': _('Realistic concept art'),
    'monochrome-sketch': _('Monochrome sketch'),
  };
  const selection = passage?.selectedText ?? generation?.selectedTextPreview;
  const source = [passage?.bookTitle, passage?.chapter].filter(Boolean).join(' · ');
  const canEdit = passage && !generation;

  if (!passage && !generation) return null;

  return (
    <section aria-label={_('Passage')} className={clsx(atlas['composer'], 'space-y-4 px-5 pt-5')}>
      {selection && (
        <figure>
          <figcaption className='text-base-content/75 mb-2 truncate text-xs font-medium'>
            {source || _('Passage')}
          </figcaption>
          <blockquote
            dir='auto'
            className='border-warning/75 bg-warning/10 max-h-32 overflow-y-auto whitespace-pre-wrap break-words rounded-e-lg border-s-2 px-4 py-3 font-serif text-lg leading-relaxed'
          >
            <span>{selection}</span>
          </blockquote>
        </figure>
      )}
      {canEdit && (
        <div>
          <label htmlFor={styleId} className='mb-2 block text-sm font-medium'>
            <Palette aria-hidden='true' className='hidden size-4' />
            {_('Style')}
          </label>
          <select
            id={styleId}
            className='select select-bordered min-h-11 w-full text-sm'
            value={stylePreset}
            disabled={submitting}
            onChange={(event) => onStyleChange(event.target.value as StoryBoredStylePreset)}
          >
            {Object.entries(styles).map(([key, label]) => (
              <option key={key} value={key}>
                {label}
              </option>
            ))}
          </select>
          <p id={disclosureId} className='text-base-content/80 mt-3 text-sm leading-relaxed'>
            {demo
              ? _(
                  'Your selection stays in this tab. The demo shows sample artwork from The Night Atlas for each style.',
                )
              : _(
                  'StoryBored uses your selection and may send nearby text, chapter and location details to create the scene.',
                )}
          </p>
        </div>
      )}
      {generation?.stylePreset && (
        <p className='text-base-content/75 text-sm'>{styles[generation.stylePreset]}</p>
      )}
    </section>
  );
}
