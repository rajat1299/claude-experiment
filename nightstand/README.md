# Nightstand

Lay out your bedroom, shake it with recordings of real earthquakes, and see what lands on whoever is asleep. Then find the one change that helps most.

Most people never strap furniture to the wall, because nobody can picture it falling. In the 2016 Kumamoto earthquake, about 3 in 10 injuries in ordinary homes came from furniture toppling, falling or sliding ([Tokyo Fire Department](https://www.tfd.metro.tokyo.lg.jp/content/000011503.pdf)).

## What it does

- A 3D room you furnish by dragging. It runs in the browser, and the room isn't sent anywhere.
- **Shake it** plays one recording, with every piece of furniture simulated, and says what hit whom, when and how hard.
- **Lie in the bed** shows the same shake from the pillow.
- It then shakes the room 104 ways: 13 recordings from eight directions. Press any square to watch that one.
- It tries straps, taking things down and moving the bed, and shakes the room again with each. A change is only shown after all 104 shakes have been run with it, and only if it clearly helps.
- Each bed is counted by itself, and lighter hits are shown too, so "not badly hit" never hides a picture landing on a pillow.
- For anything strapped, it says whether two straps that hold 100 kg each were enough.
- A change that makes any bed worse is never suggested, even if the total falls.
- Upper floors move more. That part is worked out from a simple building model.

## Run it

```sh
sh tools/get_vendor.sh   # three.js and Rapier, exact versions, no install scripts
npm test
python3 -m http.server   # then open the page
```

## How it was checked

| Check | Result |
| --- | --- |
| One jolt, 0.75 to 2 Hz, four sizes of cupboard, against Housner's 1963 rocking equation | tips within 8% of the predicted strength |
| 468 runs of the real recordings, free-standing cupboards of three sizes, against the same equation | 242 fell here, 265 in the equation |
| Two loaded shelves against a wall at 1.5 Hz, [on a shake table in Kyoto](https://www.dpri.kyoto-u.ac.jp/nenpo/no50/ronbunB/a50b0p11.pdf) | fell at 0.77 g and 0.46 g there, about 0.5 g and 0.35 g here |
| Upper floors against sensors in two Caltech buildings (CI.CBC and CI.MIK), four earthquakes, 24 comparisons | peak shaking 1.2 times the real one on average, single floors from 0.7 to 2.5 times. All weak shaking, up to 0.11 g at the ground |
| Quick settings against ones twice as fine, 120 shakes each | same share of people hit, within a few in a hundred |

## What it can't tell you

- It assumes the building stands and people stay in bed.
- Weights, friction and hook strength are ordinary guesses, varied a little from shake to shake.
- A strap is taken to hold 1,000 newtons, then stretch 3 cm and tear out. Its stiffness comes from a [Japanese study of furniture belts](https://www.jaee.gr.jp/stack/submit-j/v07n04/070403_paper.pdf). Cheap ones, or screws in plasterboard, may hold far less.
- Cot rails don't break here, so anything over 15 kg that falls on a cot counts as falling on the child.
- Books are simulated in rows but counted as landing one at a time.
- These are strong recordings from close to each earthquake. The number is about those shakes, not about the odds of an earthquake.
- "Badly hit" is a simple line, not a medical model: 15 joules to the head, 30 to the body, or something over 15 kg left on top of someone. Half as much counts for a child's bed or a cot, which is a judgement, not a measurement. The 15 joules comes from American rules for flying drones over people (14 CFR 107.120).

## Files

| | |
| --- | --- |
| `src/motion.js` | recordings, directions, upper floors |
| `src/things.js`, `src/build.js` | furniture, and the solid pieces it's made of |
| `src/sim.js` | one shake |
| `src/crowd.js` | many shakes, and what would help |
| `src/scene.js`, `src/noise.js`, `app.js` | drawing, sound, the page |
| `tools/pack_quakes.py` | makes `data/quakes.json` from the archives' files |

## Credits

Darfield, Christchurch and Kaikōura recordings: GeoNet Aotearoa New Zealand, CC BY 3.0 NZ, accessed 25 December 2026 from https://registry.opendata.aws/geonet. Ridgecrest and the Caltech buildings: Southern California Earthquake Data Center, Caltech. Shortened, resampled and tapered here. Rapier (Apache 2.0), three.js (MIT).
