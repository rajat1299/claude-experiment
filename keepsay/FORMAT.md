# How a Keepsay picture holds a voice

Version 1, December 2026. This page is enough to write a reader from nothing. All numbers are decimal unless they start with 0x. Every number, byte and checksum written as bits goes most significant bit first.

## 1. The page

A picture is a grid of square cells, `w` across and `h` down. Each cell holds one diagonal stroke through its centre. `/` is 1 and `\` is 0, looking at the picture the right way up. Thickness carries no data; it only draws the picture. Colour carries no data either.

Around the grid there is one empty cell, a black border two cells thick, and at least four empty cells. The border helps a reader but isn't needed: section 7 says how to do without it.

| Grid | w | h | | Grid | w | h |
|---|---|---|---|---|---|---|
| 0 | 240 | 360 | | 4 | 480 | 600 |
| 1 | 288 | 360 | | 5 | 160 | 200 |
| 2 | 300 | 420 | | 6 | 360 | 240 |
| 3 | 300 | 300 | | 7 | 200 | 252 |

Nothing on the page says which grid it is. Try each and see where the known strokes match.

Cells are numbered row by row from the top left: cell `i` is at column `i mod w`, row `floor(i / w)`.

## 2. The random numbers

Everything that looks random comes from this generator (mulberry32). All arithmetic is on unsigned 32-bit integers; `mul` keeps the low 32 bits; `^` is exclusive or; `>>` shifts in zeros.

    state = seed
    next(n):
        state = state + 0x6d2b79f5
        t = state
        t = mul(t ^ (t >> 15), t | 1)
        t = t ^ (t + mul(t ^ (t >> 7), t | 61))
        return floor((t ^ (t >> 14)) / 4294967296 * n)

`shuffle(list)` with a generator: for `i` from the last index down to 1, swap `list[i]` with `list[next(i + 1)]`.

Check: with seed 7, `next(1000)` gives 11, 61, 976, 699, 521.

## 3. Known strokes and the order of the rest

For grid `g`, start one generator with seed `0x51a70000 + g`. Go through all cells in number order. A cell whose column and row both leave 2 when divided by 4 is a *known stroke*, and its value is `next(2)`. Every other cell goes on a list. Then, with the same generator, shuffle the list. Data bits are written to the cells in that order. Cells left over at the end hold noise.

Check: grid 5 has 30000 data cells, and the first five in order are cells 31867, 17293, 23357, 14928, 19108.

## 4. What is written

First the header, then up to three groups, one after another along that order.

**Header.** 136 bits: format version (4 bits, value 1), number of voice frames `T` (12), length of the caption in bytes `C` (8), then five 16-bit numbers. The first three are the sizes of the groups in units of 32 strokes, 0 for a group that isn't there. The other two are 0. The last 32 bits are the checksum of the first 104. These 136 bits are encoded to 408 (section 5) and the whole run of 408 is written six times, one after another.

**Groups.** Group 1 holds the caption (`C` bytes of UTF-8) followed by voice layers 0 to 3. Group 2 holds layers 4 to 7, group 3 layers 8 to 15. A layer is `T` numbers of 11 bits each, in time order. Each group ends with a 32-bit checksum of its bits. Then each bit is flipped if `next(2)` is 1, from a generator with seed `0xacc0`, `0xacc1` or `0xacc2` for groups 1, 2 and 3; that covers the checksum too. The group is then encoded so that it fills its size times 32 strokes: `K` is all of its bits including the checksum, and `M` is what's left.

**Checksum.** The usual CRC-32 (as in zip and PNG). Pack the bits into bytes, first bit highest, with zeros filling up the last byte.

Read groups in order. If a checksum doesn't match, stop there: throw that group and later ones away and play the layers before it. Never play numbers whose checksum fails.

## 5. Error correction

Each block has `K` message bits and `M` check bits, written message first. Build the code like this:

1. Start a generator with seed `0x4b530000 ^ (K * 31 + M)`.
2. Message bit `i` has 8 links if `i` is divisible by 5, otherwise 3 (never more than `M`). Number all the links in order, bit 0's first. Let `E` be how many there are.
3. Make a list `s` with `s[e] = e mod M` and shuffle it. `s[e]` is the check that link `e` goes to.
4. Go through the bits in order, and each bit's links in order. While link `e` goes to the same check as any other link of that bit, earlier or later, swap `s[e]` with `s[next(E)]`, trying at most 50 times per link.

Check bit 0 is the parity (sum modulo 2) of all links into check 0. Check bit `m` is the parity of all links into check `m` plus check bit `m - 1`. A bit linked twice to one check counts twice.

It's a low-density parity-check code. Decode it by belief propagation, with torn or unreadable strokes entered as "don't know". The normalised min-sum method with 60 rounds and a factor of 0.8 is enough. For the header, first add up the evidence from its six copies.

Check: for K = 12 and M = 10, message 1 0 1 1 0 0 1 0 1 1 1 0 gives check bits 0 0 1 1 1 0 0 1 1 1.

## 6. From numbers to sound

The layers are codebook numbers of the Mimi speech codec by Kyutai (24 kHz, 12.5 frames a second, 2048 entries a codebook). Layer 0 is Mimi's first codebook, the semantic one, and layers 1 to 15 are its first fifteen acoustic ones, in Mimi's own order. Give the layers you have to a Mimi decoder and leave the others out. `T / 12.5` is the length in seconds.

Mimi is described in "Moshi: a speech-text foundation model for real-time dialogue" (Défossez and others, 2024). Its weights are published under CC BY 4.0 as `kyutai/mimi`. If the weights are lost, the numbers can't be turned back into sound, so keep a copy of the one-file reader: it has them inside.

## 7. Reading a photograph

This part is advice, not format.

- The strokes make two sharp peaks in the spectrum of any small patch, at right angles, at 1.414 cycles a cell. They give the size, tilt and turn of the cells there.
- Look at which way each stroke leans in a patch of about 36 by 36 cells, and slide it over the known strokes of every grid in all four turns. A quarter turn also swaps `/` and `\`. The right place stands out by about eight standard deviations.
- Follow the known strokes outward from there, fitting a perspective and then small local bends.
- For each stroke, weigh how sure you are by how well the known strokes around it match. Enter zero where they don't.
- Evidence from several photos of the same picture can be added together, stroke by stroke.

## 8. A whole example

`test/example.json` holds a caption, the voice numbers, and every stroke of the grid 5 picture they make.
