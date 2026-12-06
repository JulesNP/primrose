// Move encoding from game.cpp: grid index 0..48 -> first 49 base64 digits.
export const base49Encode = (n) => {
    if (n < 26)
        return String.fromCharCode(65 + n);
    if (n < 49)
        return String.fromCharCode(97 + n - 26);
    throw new Error(`bad base-49 value ${n}`);
};
/** Returns -1 for characters outside the alphabet. */
export const base49Decode = (ch) => {
    const c = ch.charCodeAt(0);
    if (c >= 65 && c < 65 + 26)
        return c - 65;
    if (c >= 97 && c < 97 + 23)
        return c - 97 + 26;
    return -1;
};
export const isValidMoveString = (s) => /^[A-Za-w]*$/.test(s);
//# sourceMappingURL=base49.js.map