import { useTranslation } from 'next-i18next';
import { useWorkspace } from '@/components/workspace/WorkspaceProvider';
import { GuardedLink } from '@/components/workspace/GuardedLink';
import { PROVIDER_CREDENTIALS_ANCHOR } from '@/lib/credentials/settings-anchor';

/**
 * Where the Owner changes the workspace's OpenAI key, when a step stopped on
 * it (#291). Members cannot change keys, so they get no link; the sentence
 * beside it already says the Owner can.
 */
export function KeySettingsLink() {
  const { t } = useTranslation('ideas');
  const { current } = useWorkspace();
  if (current.role !== 'OWNER') return null;
  return (
    <GuardedLink
      href={`/w/${current.slug}/settings#${PROVIDER_CREDENTIALS_ANCHOR}`}
      className="link text-sm font-semibold"
      data-testid="key-settings-link"
    >
      {t('key-settings-link')}
    </GuardedLink>
  );
}
