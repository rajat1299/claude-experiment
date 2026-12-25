# A museum moves house

The second real run, on 25 December 2026, after [the school kitchen](../kitchen/README.md). It asks more: six Claude agents (Sonnet), four of them writing at the same moment, all with plain `psql` through `retcon serve`. They were not told about it. [schema.sql](schema.sql) is what they started with: 24 objects, five rooms that are too damp, too bright or too full for some of them, and ten materials with their limits.

| Who | What they were asked | At the same time |
|---|---|---|
| Placer one, Placer two | half the objects each: a room whose light and air suit the material | yes |
| Packer | a crate for each object | yes |
| Labels | a friendly label for each object | yes |
| Lenders | a letter to the owner of each object on loan | after those |
| Tour | ten stops, room by room | after those |

None of them met an error or had to try anything twice.

## The correction

The figurehead of a woman had been entered as *bare wood*. She is *painted* wood. That is one word in one of the first of 88 actions, and it matters: paint comes off, so she needs less light, drier air, and no blankets.

```sh
retcon amend $DB 13 '{"bare wood": "painted wood"}' --apply --reason "It has paint on it"
```

It took half a second. Of the 76 actions since then, 46 had seen nothing of it. The other 29 were decisions by agents that had, at some point, listed all objects. 21 of those neither mention nor touch anything that is different, and one command keeps them. Eight were asked again, by two new agents that knew only what the questions told them:

| | Answer |
|---|---|
| Label of the figurehead, one of six in the same statement | written again: painted wood, and why you should not touch it |
| Her crate | packed another way, with nothing pressing on the paint |
| Her stop on the tour | written again, with the right limits |
| The letter to her owner in Oslo | written again |
| Her place in the hall | stands: 50% humidity and 150 lux are just within the new limits |
| Two about the model boat and its crate, one about the oak rudder | stand. They share a material with one version of the figurehead |

Then something happened that nobody had arranged. The two agents answered at the same time, and the packer's new answer changed the crate *after* the letter to Oslo had been written again. That letter still promised to wrap her in soft blankets. So it was asked once more, by itself:

```
#81  Lenders: INSERT INTO lender_letter …
      packing: Wrapped in soft blankets, foam cradle in a rigid crate → Custom foam cradle in a rigid crate,
               loose tissue over, no wrap touching paint
```

One agent's second thoughts had reached another agent's letter. Afterwards no label, crate, letter or tour stop says anything about the figurehead that is not true, and everything about the other 23 objects is as it was.

## What it changed in Retcon

- The report repeated the same difference for all 29 decisions. Now it is told once.
- The placement of the figurehead was at first filed under those that mention nothing. Its statement gave her number without saying what it was a number of. Now the rows that a decision wrote are looked at as well.
- A long statement says where in it the matter comes up. Without that, the label looked like a false alarm even to its author, because the first of its six rows is about a regatta.
- A few words of a longer text can be corrected: `'{"bare wood": "painted wood"}'` in the middle of a letter. The agents had to write whole statements again.
- Of two long texts, the part that differs is shown, and not the beginning of both.
- Questions start with what is different when there is a lot to read, and leave out the bulk of answers that are the same.

The correction was applied again after the first three of these changes, before the questions were answered. The agents' own work was not repeated. The last letter was answered by the Claude that builds Retcon.
