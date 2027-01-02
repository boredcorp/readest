import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';
import ThemeModeSelector from '@/components/settings/color/ThemeModeSelector';
import BackgroundTextureSelector from '@/components/settings/color/BackgroundTextureSelector';
import { PREDEFINED_TEXTURES } from '@/styles/textures';

vi.mock('@/hooks/useTranslation', () => ({ useTranslation: () => (key: string) => key }));
vi.mock('@/hooks/useResponsiveSize', () => ({ useResponsiveSize: (size: number) => size }));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  localStorage.removeItem('atmosphereActive');
});

describe('Reader appearance without bundled media', () => {
  it.each(['light', 'dark'] as const)('leaves repeated %s selection silent', (mode) => {
    localStorage.setItem('atmosphereActive', 'false');
    const stored = vi.spyOn(Storage.prototype, 'setItem');
    const onChange = vi.fn();
    const { getByTitle } = render(
      <ThemeModeSelector themeMode={mode} onThemeModeChange={onChange} />,
    );
    const selected = getByTitle(mode === 'light' ? 'Light Mode' : 'Dark Mode');
    selected.focus();
    fireEvent.click(selected);
    expect(document.activeElement).toBe(selected);
    expect(onChange).not.toHaveBeenCalled();
    expect(stored).not.toHaveBeenCalledWith('atmosphereActive', expect.any(String));
    expect(localStorage.getItem('atmosphereActive')).toBe('false');
    fireEvent.click(getByTitle(mode === 'light' ? 'Dark Mode' : 'Light Mode'));
    fireEvent.click(getByTitle('Auto Mode'));
    expect(onChange.mock.calls).toEqual([[mode === 'light' ? 'dark' : 'light'], ['auto']]);
  });

  it('displays None for retired choices without rewriting the saved preference', () => {
    const select = vi.fn();
    const upload = vi.fn();
    const { container, getByText, queryByText } = render(
      <BackgroundTextureSelector
        predefinedTextures={PREDEFINED_TEXTURES}
        customTextures={[]}
        selectedTextureId='paper'
        backgroundOpacity={0.6}
        backgroundSize='cover'
        onTextureSelect={select}
        onOpacityChange={vi.fn()}
        onSizeChange={vi.fn()}
        onImportImage={upload}
        onDeleteTexture={vi.fn()}
      />,
    );
    expect(PREDEFINED_TEXTURES.map((t) => t.id)).toEqual(['none']);
    expect(select).not.toHaveBeenCalled();
    expect(queryByText('Opacity')).toBeNull();
    expect(container.querySelector('[style*="url("]')).toBeNull();
    fireEvent.click(getByText('None'));
    expect(select).toHaveBeenCalledWith('none');
    fireEvent.click(getByText('Import Image'));
    expect(upload).toHaveBeenCalledOnce();
  });
});
