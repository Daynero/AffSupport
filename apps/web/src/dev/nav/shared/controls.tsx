import { useState } from 'react';
import { SegmentedControl } from '../../../components/ui';
import { useTheme } from '../../../lib/theme';
import type { Theme } from '../../../lib/theme';

/** The real theme switch: it changes the whole page, in every shell. */
export function ThemeControl({ size = 'sm' }: { size?: 'xs' | 'sm' | 'md' }) {
  const { theme, setTheme } = useTheme();
  return (
    <SegmentedControl<Theme>
      label="Тема"
      size={size}
      value={theme}
      onChange={next => setTheme(next)}
      options={[
        { value: 'light', label: 'Світла' },
        { value: 'dark', label: 'Темна' }
      ]}
    />
  );
}

type Language = 'uk' | 'en';

/** The language switch is local to the prototype: nothing is translated. */
export function LanguageControl({ size = 'sm' }: { size?: 'xs' | 'sm' | 'md' }) {
  const [language, setLanguage] = useState<Language>('uk');
  return (
    <SegmentedControl<Language>
      label="Мова"
      size={size}
      value={language}
      onChange={setLanguage}
      options={[
        { value: 'uk', label: 'UA' },
        { value: 'en', label: 'EN' }
      ]}
    />
  );
}
