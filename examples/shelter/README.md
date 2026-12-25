# A week at an animal shelter

The [kitchen](../kitchen/README.md), the [museum](../museum/README.md) and the [choir](../choir/README.md) show what Retcon does, but nobody can say what the right answer would have been. Here one can. Everyone at this shelter follows [written rules](RULES.md), so the same week can be run again with the right weight from the start, and compared row by row. ([week.js](week.js) is the week, and it is one of the tests.)

On Monday Intake writes that Juno weighs 4.2 kg. She weighs 42. By Saturday evening that has made 47 rows and messages wrong, and hardly any of them have anything to do with Juno's weight at first sight:

- She got a small pen. So the next small dog got the next small pen, and the one after that the last, until a small animal ended up in a medium pen and a medium one in a large pen: eleven animals are in the wrong pen.
- A volunteer who can hold 30 kg walked her, so the next one walked Moss.
- A family that can manage 8 kg was invited to meet her. Olive, who should have been theirs, was offered to somebody else.
- Every feed order was 760 g short.
- 17 of the 47 messages that went out were wrong.

## Is the repair right?

Someone who follows the rules to the letter, and knows only what is in the question, is asked again about 61 of the 126 decisions. Afterwards all 47 are right and nothing else has changed: it is, row by row, the week with the right weight.

It was not at first. Pens was asked “these pens are free now, do you still want S2 for Biscuit?” and was not told what Biscuit weighs, because that had not changed. A question now shows the rest of the conversation too, and not only what is different in it.

## Is it any better than a good agent with a backup?

Not here. Ten Claude agents (Sonnet) got the same task, each alone. Five had the backup from Monday morning and an audit log of every statement and message of the week. Five had Retcon. The first six also got the rules. The last four did not, and had to work out from the record how everybody works.

| | Backup and audit log | Retcon |
|---|---|---|
| With the rules | 3 of 3 entirely right, 38 to 52 seconds | 3 of 3 entirely right, 60 to 78 seconds |
| Without them | 2 of 2 right, 54 to 64 seconds (one wrote “42.0 kg” where the shelter writes “42 kg”) | 2 of 2 entirely right, 94 to 96 seconds |

All of the first group did the same clever thing: they wrote a small program that does what everybody at the shelter does, checked that it reproduces the week as it was, and ran it with 42. Most of the second group did that too, to check what Retcon had done.

So if decisions follow rules, and somebody can write those down in twenty lines, do that. You need Retcon for the other kind: where a person or a model weighed something up and wrote a text about it, a program that decides the same way does not exist, and asking everybody everything again gives you a different week. That is what the other three examples are about. We have not measured how a good agent with an audit log does there.

## What all ten said by themselves

“The record now says that Juno got 210 mg. She was given 30. Tell the vet.”

They were right, and Retcon did not say it. It treated messages as things that have happened, and rows as things that can be corrected. But some rows say what was done. Now you can tell it which:

```sh
$ retcon happened shelter.db dose walk
Rows of dose, walk say what was done in the world. 9 of them say something else now than when it was done: retcon letters shelter.db

$ retcon letters shelter.db
  Was done differently: dose Juno Monday wormer from #3
      animal: Juno
      day: Monday
      drug: wormer
      mg was:       30
         should be: 210
```

That works after a repair as well, because the first version of every action is kept.
