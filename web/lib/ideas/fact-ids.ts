import type { IdeasDetail } from './ideas-view';

/**
 * The AI cites the product's facts and guesses by their ids (`f5`, `i2`) and
 * sometimes writes them into the sentences the user reads: an item of an ad's
 * checklist, why a check failed, why a claim is worth testing (#403). Nothing
 * on the page carries an id, so the user cannot tell what is meant. What is
 * stored stays as it was written; only what the page reads is cleaned.
 */

export interface FactIds {
  facts: readonly string[];
  /** Ids of guesses. They look like models of real products (`Kestrel i3`). */
  guesses: readonly string[];
}

/** A fact may be called by a word (`warranty`): only these are surely ids. */
const NUMBERED = /[\d_]/;
const HAN = '[\u3400-\u9fff]';
/** Before the first id. Captured, not looked behind at: Safari before 16.4 cannot. */
const START = '(^|[^A-Za-z0-9_])';
/**
 * Between two ids that are named together: `f1, f2, and f3`, `f1-f3`, and in
 * Chinese ， 、 和 与 及 或 至 到.
 */
const BETWEEN =
  '(?:\\s*(?:[,/&~–-]|and(?![A-Za-z0-9])|or(?![A-Za-z0-9])|[\uff0c\u3001\u548c\u4e0e\u53ca\u6216\u81f3\u5230]))+\\s*';
/** 事实, 推测 and 推断: a fact, a guess, an inference. */
const CHINESE_NOUN = '(?:\u4e8b\u5b9e|\u63a8\u6d4b|\u63a8\u65ad)';
/** The word that already says what the ids stand for. */
const NOUN = `(?:facts?|inferences?|assumptions?)(?:\\s+ids?)?\\s+|${CHINESE_NOUN}\\s*`;
/**
 * What stands in for an id, in the language of the sentence it is in: the AI
 * may have written it in another one than the page's, so this is not copy of
 * the page. The Chinese is 产品事实.
 */
const IN_ENGLISH = 'the product facts';
const IN_CHINESE = '\u4ea7\u54c1\u4e8b\u5b9e';

const anyOf = (ids: readonly string[]) =>
  `(?:${ids
    .map((id) => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
    .join('|')})(?![A-Za-z0-9_])`;

/** `text` with the ids it names left out, or put as "the product facts". */
export function withoutFactIds(text: string, ids: FactIds): string {
  const facts = ids.facts.filter((id) => NUMBERED.test(id));
  const all = [...facts, ...ids.guesses.filter((id) => NUMBERED.test(id))];
  if (!all.length) return text;
  const one = anyOf(all);
  const names = new RegExp(START + one);
  if (!names.test(text)) return text;
  const list = `${one}(?:${BETWEEN}${one})*`;
  const several = new RegExp(`${one}${BETWEEN}${one}`);
  const fact = facts.length ? new RegExp(START + anyOf(facts)) : null;
  const chinese = new RegExp(HAN).test(text);

  // Two of these ignore case, for "Fact": `names` then tells `F1` from `f1`.
  const out = text
    // Brackets that hold nothing else: "(Fact f1)", "（f1、f2）".
    .replace(
      new RegExp(`\\s*[(\uff08[]\\s*(?:${NOUN})?${list}\\s*[)\uff09\\]]`, 'gi'),
      (match) => (names.test(match) ? '' : match)
    )
    // "facts f1 and f2": the word is there already.
    .replace(
      new RegExp(`(^|[^A-Za-z])(${NOUN})(${list})`, 'gi'),
      (match, before: string, noun: string, listed: string) => {
        if (!names.test(listed)) return match;
        const word = noun.trim();
        const plural =
          several.test(listed) && /^(?:fact|inference|assumption)$/i.test(word);
        return `${before}${word}${plural ? 's' : ''}`;
      }
    )
    // Ids on their own. A guess's id counts only beside a fact's: alone it
    // may be a real product's name.
    .replace(
      new RegExp(`${START}(${list})`, 'g'),
      (match, before: string, listed: string, at: number, whole: string) => {
        if (!fact?.test(listed)) return match;
        if (chinese) return `${before}${IN_CHINESE}`;
        const first = /(?:^|[.!?]\s+)$/.test(whole.slice(0, at) + before);
        return `${before}${first ? 'T' + IN_ENGLISH.slice(1) : IN_ENGLISH}`;
      }
    );
  return chinese
    ? // Chinese runs on without spaces, so the one before the id goes too.
      out
        .replace(new RegExp(`(${CHINESE_NOUN})[ \\t]+(?=${HAN})`, 'g'), '$1')
        .replace(new RegExp(`(${HAN})[ \\t]+(?=${IN_CHINESE})`, 'g'), '$1')
    : out;
}

/**
 * Every id the AI could have named in these ideas. A check keeps the ids it
 * was given, so a fact deleted since is still known by it; a statement without
 * a source keeps the id it had as a fact.
 */
export function factIdsOf(detail: IdeasDetail): FactIds {
  const understanding = detail.understanding;
  const facts = new Set<string>();
  for (const fact of understanding?.facts ?? []) facts.add(fact.id);
  for (const claim of understanding?.unsupported_claims ?? [])
    facts.add(claim.id);
  for (const ad of detail.ads ?? []) {
    for (const id of ad.check?.fact_ids ?? []) facts.add(id);
    for (const finding of ad.check?.findings ?? [])
      for (const id of finding.fact_ids ?? []) facts.add(id);
  }
  return {
    facts: Array.from(facts),
    guesses: (understanding?.inferences ?? []).map((item) => item.id),
  };
}

/** `item` with these texts cleaned; `item` itself when none of them changed. */
function cleaned<T extends object>(
  item: T,
  keys: readonly (keyof T)[],
  ids: FactIds
): T {
  const changed: Partial<T> = {};
  for (const key of keys) {
    const text = item[key];
    if (typeof text !== 'string') continue;
    const words = withoutFactIds(text, ids);
    if (words !== text) changed[key] = words as T[keyof T];
  }
  return Object.keys(changed).length ? { ...item, ...changed } : item;
}

/**
 * `list` itself when `read` changed nothing in it. A list that is not there
 * stays so: cleaning a few words must never be what breaks a page.
 */
function each<T>(list: T[], read: (item: T) => T): T[] {
  const next = list?.map(read);
  return next?.some((item, index) => item !== list[index]) ? next : list;
}

/** What a check says of an ad, as the page reads it; the same list when nothing changed. */
export function readableFindings<
  T extends { description?: string; rationale: string; suggested_fix: string },
>(findings: T[], ids: FactIds): T[] {
  return each(findings, (finding) =>
    cleaned(finding, ['description', 'rationale', 'suggested_fix'], ids)
  );
}

/**
 * The ideas as the page reads them. Only words nobody compares are cleaned:
 * a claim's `proposition` and an ad's `checks` decide whether an image still
 * fits its ad, so they stay as they are stored.
 */
export function readableIdeas(detail: IdeasDetail): IdeasDetail {
  const ids = factIdsOf(detail);
  const angles = each(detail.ideas?.angles ?? [], (angle) =>
    cleaned(angle, ['rationale'], ids)
  );
  const ads = each(detail.ads, (ad) => {
    if (!ad.check) return ad;
    const findings = readableFindings(ad.check.findings, ids);
    return findings === ad.check.findings
      ? ad
      : { ...ad, check: { ...ad.check, findings } };
  });
  const sameAngles = !detail.ideas || angles === detail.ideas.angles;
  if (sameAngles && ads === detail.ads) return detail;
  return {
    ...detail,
    ads,
    ideas:
      detail.ideas && !sameAngles ? { ...detail.ideas, angles } : detail.ideas,
  };
}
