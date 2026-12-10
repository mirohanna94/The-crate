// Shared by refresh.mjs and build.mjs: how a song is named when looking it up on Genius.
export const songTitle = t => String(t)
  .replace(/\s+-\s+(\d{4}\s+)?(remaster|remastered|mono|stereo|single|radio|album|original|edit|version|bonus|mix|from|live|explicit|clean)\b.*$/i, '')
  .replace(/\s*[([](feat|ft|with|featuring|prod|remaster|remastered|bonus|explicit|clean)\b.*?[)\]]/gi, '')
  .trim();
const n = s => String(s).toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/&/g, ' and ').replace(/[^\p{L}\p{N} ]/gu, ' ').replace(/\s+/g, ' ').replace(/^the /, '').trim();
export const songKey = (artist, title) => n(artist) + '|' + n(songTitle(title));
export const norm = n;
