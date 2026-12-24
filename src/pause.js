/** Two programs that keep bumping into each other should not do it in step. */
export const pause = (tries) => new Promise((r) => setTimeout(r, Math.random() * Math.min(200, 5 * 2 ** tries)));
