import enIdeas from '../../locales/en/ideas.json';
import zhIdeas from '../../locales/zh-CN/ideas.json';
import type { components } from '@/lib/domain-client/generated/domain-v1';

/**
 * While an addition is being drafted, the ideas page says what is being added:
 * `ideas-adding-<kind>` for each `IdeasCallAddition.kind` (#200, #321). The
 * record lists every kind the generated type has, so a new kind fails the type
 * check until it is named here, and this spec until it has its copy.
 */
type AdditionKind = components['schemas']['IdeasCallAddition']['kind'];

const KINDS: Record<AdditionKind, true> = {
  claim: true,
  expression: true,
  element_versions: true,
};

describe.each([
  ['en', enIdeas],
  ['zh-CN', zhIdeas],
])('what is being added, in %s', (_locale, ideas) => {
  it.each(Object.keys(KINDS))(
    'ideas-adding-%s has its own sentence',
    (kind) => {
      const sentence = (ideas as Record<string, string>)[
        `ideas-adding-${kind}`
      ];
      expect(typeof sentence).toBe('string');
      expect(sentence.trim()).not.toBe('');
      expect(sentence).not.toContain('_'); // a sentence, never the kind's code
    }
  );
});
