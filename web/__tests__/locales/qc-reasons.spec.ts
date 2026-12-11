import enIdeas from '../../locales/en/ideas.json';
import zhIdeas from '../../locales/zh-CN/ideas.json';
import { QC_REASONS } from '@/lib/ideas/qc';

/** Each reason a rejected ad can carry has its own sentence in both languages (design §5.2). */
describe.each([
  ['en', enIdeas],
  ['zh-CN', zhIdeas],
])('the quality-check reasons, in %s', (_locale, ideas) => {
  it.each([...QC_REASONS])('qc-reason-%s has its own sentence', (reason) => {
    const sentence = (ideas as Record<string, string>)[`qc-reason-${reason}`];
    expect(typeof sentence).toBe('string');
    expect(sentence.trim()).not.toBe('');
    expect(sentence).not.toContain('_'); // a sentence, never the reason's code
  });
});
