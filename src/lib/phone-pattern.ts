// Philippine mobile numbers. .secretlintrc.json carries the same source. The lookarounds
// skip decimals, dates and hashes; the longest match must fit the output guard's held tail.
export const PH_MOBILE_PATTERN =
  /(?<![0-9A-Za-z])(?<!\d[.-])(?!(?:0|63)\.\d{4})(?!\d{2}[.-]\d{2}[.-](?:19|20)\d{2})(?:\+?63(?:[ .-]{0,2}\(0\))?|0)[ .()-]{0,2}9(?:[ .()-]{0,2}\d){9}(?![0-9A-Za-z])/;
