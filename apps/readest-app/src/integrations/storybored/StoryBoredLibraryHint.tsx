import Link from 'next/link';
import { setSceneDemo, useSceneDemo } from './scene-demo';

import { useAuth } from '@/context/AuthContext';
import { useTranslation } from '@/hooks/useTranslation';

export default function StoryBoredLibraryHint() {
  const _ = useTranslation();
  const { isReady, user } = useAuth();
  const demo = useSceneDemo();

  if (!isReady) return _('Open a book or import one from your device.');
  if (user?.id) return _('Open a book, select a passage and choose StoryBored to illustrate it.');

  if (demo !== 'unavailable') {
    const active = demo === 'active';
    return (
      <>
        {active
          ? _('Open a book and select a passage to preview a scene.')
          : _('Explore sample illustrations without spending Ink.')}{' '}
        <button type='button' className='sb-demo-toggle' onClick={() => setSceneDemo(!active)}>
          {active ? _('Exit demo') : _('Start scene demo')}
        </button>
      </>
    );
  }
  return (
    <>
      {_('You can read without signing in.')}{' '}
      <Link
        href='/auth'
        prefetch={false}
        className='text-base-content focus-visible:outline-primary rounded-sm font-medium underline decoration-current underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-2'
      >
        {_('Sign in to illustrate a passage.')}
      </Link>
    </>
  );
}
