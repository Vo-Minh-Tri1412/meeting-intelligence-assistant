const tokens = text => [...text.matchAll(/\S+/gu)];

// Offsets identify the number of raw tokens before a break. A proposal cannot supply text.
export function splitText(text, proposedOffsets) {
  const words = tokens(text);
  const groups = [];
  if (!words.length) return [{firstWord:0, endWord:0, text}];
  const offsets = Array.isArray(proposedOffsets) && proposedOffsets.every((offset, index) =>
    Number.isInteger(offset) && offset > (proposedOffsets[index - 1] ?? 0) && offset < words.length
  ) ? proposedOffsets : null;
  let proposalIndex = 0;
  for (let start = 0; start < words.length;) {
    const limit = Math.min(start + 12, words.length);
    let end = limit;
    if (offsets) {
      end = offsets[proposalIndex++] ?? words.length;
    } else if (limit < words.length) {
      const choices = [];
      for (let i = start + 8; i <= limit && words.length - i >= 4; i++) {
        const word = words[i - 1][0];
        const boundary = /[.!?…]["'”’)]*$/u.test(word) ? 2 : /[,;:]["'”’)]*$/u.test(word) ? 1 : 0;
        choices.push({i, score: boundary * 10 - Math.abs(i - start - 10)});
      }
      if (choices.length) end = choices.sort((a,b)=>b.score-a.score)[0].i;
      else if (words.length - limit < 4) end = words.length - 4;
    }
    const first = start === 0 ? 0 : words[start].index;
    const last = end === words.length ? text.length : words[end].index;
    groups.push({firstWord:start, endWord:end, text:text.slice(first,last)});
    start = end;
  }
  return groups;
}


