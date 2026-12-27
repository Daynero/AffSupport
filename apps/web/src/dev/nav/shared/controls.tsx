import { useState } from 'react';
import { SegmentedControl } from '../../../components/ui';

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
