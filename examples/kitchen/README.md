# A week in a school kitchen

This is one real run, on 25 December 2026. Five Claude agents (Sonnet) ran a made-up school kitchen with nothing but `psql`. They were pointed at port 5433, where `retcon serve` was listening, and were not told about it. Nobody wrote their SQL for them, and nothing below was picked from several attempts at the morning. [schema.sql](schema.sql) is what they started with: nine children, eight dishes, and what is in them.

## The morning

| Who | What they were asked | What they did |
|---|---|---|
| Registrar | enter the slips the parents handed in | four allergies and a new child, in one transaction |
| Rota | one helper a day | five rows |
| Menu | five dishes, and another dish for whoever cannot eat one | bean chilli, chicken, lentil soup, **hummus on Thursday**, pasta; two swaps for Ben, who cannot eat wheat |
| Shopper | what has to be bought | eight ingredients, worked out from menu, swaps, children and stock in one statement |
| Letters | tell the parents of children with allergies | four letters |

While they worked, a delivery of peas was entered by a program that knows nothing of any of this.

The slip said that Farah is allergic to sesame, badly. It had been read as soy. So hummus stayed on the menu for everybody, and Farah's parent got a letter: *“every dish from Monday to Friday is safe for Farah”*.

## The correction

```sh
retcon amend $DB 6 '{"soy": "sesame"}' --apply --reason "It says sesame on the slip"
```

Of the 29 things that had happened, 17 of the 24 since then were not affected, among them the rota and the peas. One was the slip itself. Six decisions came up again, and Retcon had already repeated their statements on the corrected facts. The menu agent had written its swaps as a query, so Farah was given another dish on Thursday at once, and the shopping list changed with it. But the same query had a reason written into it, and this is what the question showed:

```
#15  Menu: insert into menu … insert into swap …
      child_id 6 (Farah), allergen: soy → sesame
      if it stands, swap ["2027-01-14","6"]: also writes … dish_id: 7,
                    why: Farah has a wheat allergy (serious, coeliac); Hummus plate with carrots contains wheat
```

The right dish for the wrong reason. New agents, who knew only what the questions told them, answered:

| | Answer |
|---|---|
| Menu | the same menu, with the second statement written so that each reason comes from the child's own allergy |
| Shopping list | stands: the same statement now asks for 100 g more beans, 25 g less tahini and 10 g of rice, and that is right |
| Letter to Farah's parent | written again: sesame, and bean chilli on Thursday |
| Letters about Ben, Gus and Hana | stand |

Nobody had to redo the week, and nothing that was right was touched.

## What it changed in Retcon

This was the first time that SQL came in which nobody working on Retcon had written, and it showed. Correcting a value by what it says (`soy`) and not only by its column was added because of it. So was the line that says what a decision does now if it stands. The first agent asked for that after having to work it out from the statement. The second one, who had it, saw the false reason straight away. `--preview`, reading an answer from stdin, and help for a single command come from their complaints too.
