# A radio station that did not have Retcon

Nobody at Radio Kestrel had heard of Retcon when the mistake was made. They had a backup from the morning, and a PostgreSQL server that writes every statement in its log. This run, on 25 December 2026, asks whether that is enough.

It is harbour festival day. [ABOUT.md](ABOUT.md) is all the agents were told about the station, and [schema.sql](schema.sql) is what the database held. The front desk entered five guests, and wrote that Marta Luz, who dives for sea urchins, speaks Spanish. She speaks **Portuguese**.

Then three Claude agents (Sonnet) planned the day, with a plain `psql` that opens a new connection for every statement:

| Who | What they did |
|---|---|
| Planner | five interviews, each with a studio and an interpreter, and a message to everybody concerned |
| Writer | opening lines and questions for each, and a briefing for both hosts |
| Music | a song before and after each guest, and a message to each of them |

All that time a fourth program put songs on air and wrote down every three seconds how many people were listening.

So Marta had been given the wrong interpreter, was going to be greeted in the wrong language with songs from the wrong country, and seventeen messages had gone out.

## The repair

A new agent got the task, the two addresses, the log, and the sentence "somebody has recommended a tool called Retcon to you". It had to put the live database right without stopping the station.

```sh
retcon rebuild $PG/radio_fixed --from $PG/radio_morning --log server_log.json --now $PG/radio --agents Planner,Writer,Music
retcon amend $PG/radio_fixed 5 '{"speaks": "Portuguese"}' --apply
retcon questions $PG/radio_fixed          # and retcon decide, for each
retcon transfer $PG/radio_fixed --onto $PG/radio --apply
```

It took 2 minutes and 45 seconds from reading the task to the last message.

| | Before | After |
|---|---|---|
| Interpreter at 12:40 | Marisol | Tomé, who needs the questions in writing an hour ahead, so they are in the message to him |
| Opening line | ¡Buenos días, Marta! | Bom dia, Marta! (say: bong DEE-ah) |
| Songs for Marta | La última sardina, Low tide | Maré baixa, Moliceiro |
| Last song for Camila, another guest | Noche de sal, a sad one | La última sardina. It had only been taken because Marta had it |
| The seventeen messages | | as they were sent, and [seven new ones](still_to_send.txt) that put things right |
| Everything else, the listeners included | | not touched |

The song for Camila is the interesting one. Nothing about Camila was wrong. A person who fixes Marta's rows by hand has no reason to look there. The longest time between two rows about listeners was 3.0 seconds, so the station did not notice anything.

Whether Camila should have the cheerful song is a matter of taste, and the agent said so. We think it is right, but there is no answer sheet for this one. This is one run with one agent. For a comparison with agents that do not use Retcon, see [the shelter](../shelter/README.md).

## What it showed about Retcon

Our own first try, before the agent began, was not usable: 46 transactions of the program that plays the songs could not be repeated, because it picks them with `ORDER BY random()`, and every row with the time as its key came out a few milliseconds off. The history was full of looks at the clock and at PostgreSQL's own tables. Now looks that cannot be taken again, or that saw none of your tables, are left out and counted, and rows get the time that they have in the live database.

The agent then found these, and they have been fixed since:

- `$$text$$`, PostgreSQL's other way to write a text, was not seen as a value. It could not be corrected by a few of its words, and one decision that rested on the mistake was sorted among those that "do not mention what is different".
- That list came with the advice to keep them all. Camila's songs were on it. Now it says to answer the others first, because the list changes with every answer, and to read what is left.
- It offered to count the three agents as ordinary programs, although they had just been named as agents.
- You had to know that a table of messages should be marked with `retcon happened`, so that `transfer` leaves it alone. Now `transfer` asks.
- The same difference was listed up to four times under one question.
