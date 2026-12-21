import { useTranslation } from 'next-i18next';
import type { components } from '@/lib/domain-client/generated/domain-v1';

/**
 * What a fact says of its checking while passing is checking (design
 * 2026-12-18 §5.6, #382), in place of the "checked" and "not checked yet"
 * marks: a small line on one that is checked, and nothing on the others, for
 * nobody has to do anything about them. Nothing either while the switch is
 * off. It is a span, so it can sit in a checkbox's label too.
 */
export function CheckedByPass({
  fact,
  passIsCheck,
}: {
  fact: Pick<components['schemas']['Fact'], 'confirmation'>;
  passIsCheck: boolean | undefined;
}) {
  const { t } = useTranslation('ideas');
  if (!passIsCheck || fact.confirmation !== 'confirmed') return null;
  return (
    <span className="block text-xs text-gray-600 dark:text-gray-400">
      {t('profile-fact-checked-by-pass')}
    </span>
  );
}
