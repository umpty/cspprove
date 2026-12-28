import { loosens, type Policy, type Source, without } from './policy.ts';

export interface Shrunk {
  removed: Source[];
  needed: Source[];
  /** Sources that could not even be tried, because taking them out would make the policy looser. */
  kept: Source[];
  tries: number;
}

/**
 * Takes out as many sources as possible. A group is taken out at once, and when the scripts then
 * fail it is split in two. A source counts as needed only when it was tried alone. The check says
 * whether everything still holds without the sources it is given, and is asked as few times as
 * the group splitting allows.
 */
export async function shrink(
  policy: Policy,
  candidates: Source[],
  holds: (smaller: Policy, removed: Source[]) => Promise<boolean>,
): Promise<Shrunk> {
  const removed: Source[] = [];
  const needed: Source[] = [];
  const kept: Source[] = [];
  let tries = 0;
  async function visit(group: Source[]): Promise<void> {
    if (group.length === 0) {
      return;
    }
    const together = [...removed, ...group];
    let fine = false;
    if (loosens(policy, together)) {
      if (group.length === 1) {
        kept.push(...group);
        return;
      }
    } else {
      tries += 1;
      fine = await holds(without(policy, together), together);
    }
    if (fine) {
      removed.push(...group);
      return;
    }
    if (group.length === 1) {
      needed.push(...group);
      return;
    }
    const middle = Math.ceil(group.length / 2);
    await visit(group.slice(0, middle));
    await visit(group.slice(middle));
  }
  const guard = (source: Source) => /^'(nonce-|sha(256|384|512)-)/iu.test(source.value);
  await visit([...candidates.filter((source) => !guard(source)), ...candidates.filter(guard)]);
  return { removed, needed, kept, tries };
}
