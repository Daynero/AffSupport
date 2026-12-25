import { useState } from 'react';
import { Button, Input } from '../components/ui/index';
import { useI18n } from '../i18n';
import { pendingFieldCode, rememberPromoCode } from '../lib/acquisition';

/**
 * «Увійти за промокодом» on the sign-in screen (093, W6). A link-button opens the field; what is
 * typed is kept like a code from a link, and the same Google button signs in. Nothing here
 * reaches the server: the code is activated after sign-in.
 */
export function LoginPromoField() {
  const { t } = useI18n();
  const [value, setValue] = useState(() => pendingFieldCode() ?? '');
  const [open, setOpen] = useState(() => pendingFieldCode() !== null);

  if (!open) {
    return (
      <Button color="neutral" variant="link" onClick={() => setOpen(true)}>
        {t('loginPromoLink')}
      </Button>
    );
  }
  return (
    <Input
      aria-label={t('loginPromoLabel')}
      placeholder={t('loginPromoLabel')}
      autoComplete="off"
      autoCapitalize="characters"
      spellCheck={false}
      maxLength={24}
      value={value}
      onChange={event => {
        setValue(event.target.value);
        rememberPromoCode(event.target.value);
      }}
    />
  );
}
