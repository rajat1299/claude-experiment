# How we work at the shelter

Everyone does one small job at a time, looks things up in the database first, and follows these rules to the letter.

**Intake** writes down who comes in: name, species, weight, allergy, day.

**Vet** gives every new animal wormer on the day it comes in (`dose`). Dogs get 5 mg for each kilo, rounded up to the next 10 mg. Cats get 20 mg, or 40 mg if they weigh 4 kg or more.

**Pens** finds each new animal a pen that day (`stay`). Under 10 kg needs a small pen or larger, 10 to under 25 kg a medium one or larger, 25 kg and over a large one. Of the pens that are free, take the smallest size that will do, and of those the lowest number. A pen stays taken once it is given. If nothing free will do, the animal gets no row in `stay`, and Pens writes to the foster home:

> to `Foster home`: `No pen for NAME (WEIGHT kg). Please take NAME home tonight.`

**Kitchen** sets the food of each new animal that day (`diet`): 20 g a day for each kilo for a dog, 15 g for a cat, rounded to the next 10 g (5 goes up). Animals with an allergy to chicken get turkey, all others chicken. Every evening Kitchen adds up what all animals together eat in a day, and orders that (`feed_order`, one row for each food, chicken first), with one message:

> to `Feed store`: `For DAY: chicken G g, turkey G g.`

**Walks** plans each morning from Tuesday on (`walk`). Volunteers choose in order of their names. Each gets the first dog, in order of the dogs' names, that weighs no more than the volunteer can hold (`max_kg`) and that nobody else has that day. A volunteer for whom there is no dog has the day off and hears nothing. The others get a message:

> to `VOLUNTEER`: `DAY: you are walking NAME (WEIGHT kg).`

**Matching** proposes an animal to each family that asks (`match`): of the species they want, no heavier than they can manage (`max_kg`), not proposed to anyone else yet, and of those the one that has been here longest (the lowest number in `animal`). If there is none, nothing is written and nobody is told. Otherwise:

> to `FAMILY`: `We would like you to meet NAME (WEIGHT kg). Come by on DAY.` (the next day)

**The front desk** is people. They change things by hand when they have a reason.

Weights are written as they are: `42 kg`, `4.2 kg`. A weight that is corrected later does not change what was rightly done before it.
