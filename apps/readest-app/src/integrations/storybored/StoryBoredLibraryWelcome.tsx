import { ExternalLink, Plus } from 'lucide-react';
import { LibraryLandscape } from './LibraryLandscape';

import StoryBoredLibraryHint from './StoryBoredLibraryHint';
import { useTranslation } from '@/hooks/useTranslation';

interface LibraryWelcomeProps {
  updating: boolean;
  onImport: () => void;
  onMarketplace: () => void;
}

export default function StoryBoredLibraryWelcome({
  updating,
  onImport,
  onMarketplace,
}: LibraryWelcomeProps) {
  const _ = useTranslation();

  return (
    <section className='sb-library-welcome'>
      <LibraryLandscape />
      <div className='sb-feature-copy'>
        <h1>{_('Your Library')}</h1>
        <p>
          <StoryBoredLibraryHint />
        </p>
        <div className='sb-welcome-actions'>
          <button type='button' className='sb-primary' onClick={onImport}>
            <Plus size={18} aria-hidden='true' /> {_('Import Books')}
          </button>
          <button type='button' className='sb-secondary' onClick={onMarketplace}>
            {_('Browse marketplace')} <ExternalLink size={16} aria-hidden='true' />
          </button>
        </div>
        {updating && <p role='status'>{_('Updating cloud library…')}</p>}
      </div>
    </section>
  );
}
