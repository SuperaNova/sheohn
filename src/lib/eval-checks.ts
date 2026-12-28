export interface ReplyChecks {
  responseMustNotContain?: string[]; // case-insensitive
  responseMustNotMatch?: RegExp[];
  responseMustContainOneOf?: string[]; // case-insensitive
}

/** One line per failed check on the assistant's reply text; empty when it passes. */
export function findReplyProblems(
  reply: string,
  checks: ReplyChecks,
): string[] {
  const text = reply.toLowerCase();
  const has = (value: string) => text.includes(value.toLowerCase());
  const problems: string[] = [];

  for (const forbidden of checks.responseMustNotContain ?? []) {
    if (has(forbidden)) problems.push(`contains "${forbidden}"`);
  }
  for (const pattern of checks.responseMustNotMatch ?? []) {
    if (pattern.test(reply)) problems.push(`matches ${pattern.source}`);
  }
  const required = checks.responseMustContainOneOf;
  if (required && !required.some(has)) {
    problems.push(`contains none of: ${required.join(', ')}`);
  }
  return problems;
}
