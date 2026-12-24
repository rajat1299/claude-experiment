// Recorded from a real run by ten AI agents. Written by examples/rescue/export.js; do not edit.
export const agents = [
 {
  "name": "Intake agent",
  "looks": 1,
  "did": [
   {
    "id": 2,
    "state": "fixed",
    "was": [
     [
      "phone network, Raven Ridge",
      "Her phone last connected at 14:52, in a 300 m circle. Battery was at 9 percent."
     ]
    ],
    "now": [
     [
      "phone network, Mill Gully",
      "Her phone last connected at 14:52, in a 300 m circle. Battery was at 9 percent."
     ]
    ]
   }
  ]
 },
 {
  "name": "Volunteer coordinator",
  "looks": 3,
  "did": [
   {
    "id": 28,
    "state": "left",
    "was": [
     [
      "Celine: midnight",
      "cooking"
     ]
    ]
   },
   {
    "id": 29,
    "state": "left",
    "was": [
     [
      "Bram: rest",
      "rope work"
     ],
     [
      "Davi: rest",
      "driving"
     ],
     [
      "Gita: rest",
      "first aid"
     ]
    ]
   },
   {
    "id": 35,
    "state": "left",
    "was": [
     [
      "Anouk: now",
      "driving"
     ],
     [
      "Esra: now",
      "first aid"
     ],
     [
      "Finn: now",
      "radio"
     ],
     [
      "Hal: now",
      "dog handling"
     ]
    ]
   }
  ]
 },
 {
  "name": "Weather officer",
  "looks": 6,
  "did": [
   {
    "id": 30,
    "state": "kept",
    "was": [
     [
      "Raven Ridge, hazards",
      "SEVERE now (23:00). Exposed rock: wind 55 km/h rising to 70 by 00:00, 60 at 02:00; wind chill about -21 now, -27 from 00:00 to 02:00. Blowing snow, poor visibility, iced rock and falls on the ridge path; worst 00:00-03:00. Eases from 04:00 (40 km/h), 20 km/h by 06:00; dark until about 08:00."
     ]
    ]
   },
   {
    "id": 31,
    "state": "kept",
    "was": [
     [
      "Mill Gully, hazards",
      "HIGH now (23:00). Steep ravine: fresh snow hiding ice, rock and the frozen stream; slips and falls, worsening as snow builds 00:00-04:00. Likely more sheltered from wind than the ridge, but -13 by 02:00; watch for snow-laden or broken branches in gusts up to 00:00-02:00. Dark until about 08:00."
     ]
    ]
   },
   {
    "id": 32,
    "state": "kept",
    "was": [
     [
      "Upper Tarn, hazards",
      "SEVERE from 23:00 to about 04:00. Open bowl with no shelter noted: wind up to 70 km/h, wind chill near -27, drifting snow and whiteout, track easily lost. Possible wind slab on lee slopes from 00:00 (not assessed). Stay off the lake: ice untested and hidden by snow. Eases by 06:00; dark until about 08:00."
     ]
    ]
   },
   {
    "id": 33,
    "state": "kept",
    "was": [
     [
      "Old Quarry, hazards",
      "HIGH now (23:00). Stepped slate faces: snow and ice hiding edges, serious fall risk in the dark, worse 00:00-04:00 as snow builds. Do not enter the two mine entrances without a team equipped for underground work. Wind chill down to about -25 on open steps 00:00-02:00. Dark until about 08:00."
     ]
    ]
   }
  ]
 },
 {
  "name": "Search planner",
  "looks": 5,
  "did": [
   {
    "id": 16,
    "state": "changed",
    "was": [
     [
      "Raven Ridge, search priority 1",
      "Phone last connected here at 14:52 within a 300 m circle, she had asked about the ridge path, and exposed ground with worsening wind and cold leaves little time."
     ]
    ],
    "now": [
     [
      "Raven Ridge, search priority 2",
      "She had asked about the ridge path and it is exposed to worsening wind and cold, but the phone fix is in Mill Gully, not here."
     ]
    ]
   },
   {
    "id": 17,
    "state": "changed",
    "was": [
     [
      "Mill Gully, search priority 2",
      "She had also asked about the woodland path, and this wooded ravine with a frozen stream is the best match, only 40 min away, though nothing places her there."
     ]
    ],
    "now": [
     [
      "Mill Gully, search priority 1",
      "Phone last connected here at 14:52 within a 300 m circle, she had asked about the woodland path, and it is only 40 min away."
     ]
    ]
   },
   {
    "id": 18,
    "state": "kept",
    "was": [
     [
      "Upper Tarn, search priority 3",
      "No report places her here, but it is an open bowl that would be dangerous to be out in as the weather worsens."
     ]
    ]
   },
   {
    "id": 19,
    "state": "kept",
    "was": [
     [
      "Old Quarry, search priority 4",
      "No report points here, and although it is 10 min by road it can be checked later if the other sectors are empty."
     ]
    ]
   }
  ]
 },
 {
  "name": "Radio operator",
  "looks": 3,
  "did": [
   {
    "id": 21,
    "state": "left",
    "was": [
     [
      "Radio r2: to be charged",
      "battery 15 percent"
     ],
     [
      "Radio r6: to be charged",
      "battery 8 percent"
     ]
    ]
   },
   {
    "id": 22,
    "state": "left",
    "was": [
     [
      "Radio r1: ready",
      "battery 92 percent"
     ],
     [
      "Radio r3: ready",
      "battery 78 percent"
     ],
     [
      "Radio r4: ready",
      "battery 41 percent"
     ],
     [
      "Radio r5: ready",
      "battery 100 percent"
     ]
    ]
   },
   {
    "id": 23,
    "state": "left",
    "was": [
     [
      "Radio r5: ready",
      "given to Alder"
     ]
    ]
   },
   {
    "id": 24,
    "state": "left",
    "was": [
     [
      "Radio r1: ready",
      "given to Birch"
     ]
    ]
   },
   {
    "id": 25,
    "state": "left",
    "was": [
     [
      "Radio r3: ready",
      "given to Cedar"
     ]
    ]
   }
  ]
 },
 {
  "name": "Quartermaster",
  "looks": 5,
  "did": [
   {
    "id": 62,
    "state": "changed",
    "was": [
     [
      "3 × 60 m rope set for Raven Ridge",
      "First team to Raven Ridge: iced exposed rock, fall risk. Take what the team needs (1 set each)."
     ],
     [
      "12 × ice screws and crampons, sets for Raven Ridge",
      "First team to Raven Ridge: iced exposed rock, fall risk. Take what the team needs (1 set each)."
     ],
     [
      "10 × wind goggles for Raven Ridge",
      "First team to Raven Ridge: iced exposed rock, fall risk. Take what the team needs (1 set each)."
     ]
    ],
    "now": [
     [
      "3 × 60 m rope set for Mill Gully",
      "First team to Mill Gully: steep ravine, hidden ice, rock and frozen stream; slips and falls. Take what the team needs (1 set each)."
     ],
     [
      "12 × ice screws and crampons, sets for Mill Gully",
      "First team to Mill Gully: steep ravine, hidden ice, rock and frozen stream; slips and falls. Take what the team needs (1 set each)."
     ],
     [
      "10 × wind goggles for Mill Gully",
      "First team to Mill Gully: steep ravine, hidden ice, rock and frozen stream; slips and falls. Take what the team needs (1 set each)."
     ]
    ]
   },
   {
    "id": 63,
    "state": "changed",
    "was": [
     [
      "2 × casualty bag with heat packs for Raven Ridge",
      "Raven Ridge: wind chill to -27, 3 h from the hut; warm and protect casualty and team."
     ],
     [
      "2 × stove and hot drinks for Raven Ridge",
      "Raven Ridge: wind chill to -27, 3 h from the hut; warm and protect casualty and team."
     ]
    ],
    "now": [
     [
      "2 × casualty bag with heat packs for Mill Gully",
      "Mill Gully: -13 by 02:00, 40 min on foot; warm and protect casualty and team."
     ],
     [
      "2 × stove and hot drinks for Mill Gully",
      "Mill Gully: -13 by 02:00, 40 min on foot; warm and protect casualty and team."
     ]
    ]
   },
   {
    "id": 64,
    "state": "changed",
    "was": [
     [
      "1 × mountain rescue sled for Base",
      "Held at base: sled is slow on a narrow iced ridge path, send if a carry-out is confirmed; wading suits and saw suit gully/water, not bare rock."
     ],
     [
      "4 × wading suits for Base",
      "Held at base: sled is slow on a narrow iced ridge path, send if a carry-out is confirmed; wading suits and saw suit gully/water, not bare rock."
     ],
     [
      "3 × folding saw for Base",
      "Held at base: sled is slow on a narrow iced ridge path, send if a carry-out is confirmed; wading suits and saw suit gully/water, not bare rock."
     ]
    ],
    "now": [
     [
      "1 × mountain rescue sled for Mill Gully",
      "Mill Gully: sled for carry-out to the forest road, wading suits in case of breaking through the frozen stream, saw for fallen or broken branches."
     ],
     [
      "4 × wading suits for Mill Gully",
      "Mill Gully: sled for carry-out to the forest road, wading suits in case of breaking through the frozen stream, saw for fallen or broken branches."
     ],
     [
      "3 × folding saw for Mill Gully",
      "Mill Gully: sled for carry-out to the forest road, wading suits in case of breaking through the frozen stream, saw for fallen or broken branches."
     ]
    ]
   }
  ]
 },
 {
  "name": "Drone pilot",
  "looks": 9,
  "did": [
   {
    "id": 67,
    "state": "changed",
    "was": [
     [
      "Drone at 04:00 over Raven Ridge",
      "Flight 1, most likely sector. Launch only if measured wind is 45 km/h or less (forecast 40); if higher, hold. Thermal camera in the dark. Start at the 300 m circle of the 14:52 phone fix, then widen along the ridge path toward the east hut and lee-side rocks below. Report any heat source to search teams at once."
     ]
    ],
    "now": [
     [
      "Drone at 04:00 over Mill Gully",
      "Flight 1, most likely sector. Launch only if measured wind is 45 km/h or less (forecast 40); if higher, hold. Thermal camera in the dark. Start at the 300 m circle of the 14:52 phone fix, then widen along the forest road to the footbridge, the frozen stream and ravine sides. Tree cover may hide heat, so an empty pass does not clear the gully. Report any heat source to search teams at once."
     ]
    ]
   },
   {
    "id": 68,
    "state": "changed",
    "was": [
     [
      "Drone at 06:00 over Mill Gully",
      "Flight 2, second sector. Forecast wind 20 km/h, still dark: thermal camera. Fly forest road to footbridge, then along the frozen stream and ravine sides; tree cover may hide heat, so an empty pass does not clear the gully. If Mara has been found or flight 1 gave a sighting, use this flight to follow that up instead."
     ]
    ],
    "now": [
     [
      "Drone at 06:00 over Raven Ridge",
      "Flight 2, second sector. Launch only if measured wind is 45 km/h or less (forecast 20). Still dark: thermal camera. Fly the ridge path from the east hut and the lee-side rocks below. If Mara has been found or flight 1 gave a sighting, use this flight to follow that up instead."
     ]
    ]
   },
   {
    "id": 69,
    "state": "changed",
    "was": [
     [
      "Notice to everyone",
      "Drone cannot fly now: wind above its 45 km/h limit until about 04:00. Do not wait on it for ground decisions. Planned: Raven Ridge 04:00 (only if wind is 45 or less), Mill Gully 06:00. No air cover before then."
     ]
    ],
    "now": [
     [
      "Notice to everyone",
      "Drone cannot fly now: wind above its 45 km/h limit until about 04:00. Do not wait on it for ground decisions. Planned: Mill Gully 04:00 (only if wind is 45 or less), Raven Ridge 06:00. No air cover before then."
     ]
    ]
   }
  ]
 },
 {
  "name": "Dispatcher",
  "looks": 3,
  "did": [
   {
    "id": 71,
    "state": "changed",
    "was": [
     [
      "Alder team to Raven Ridge",
      "Search the 300 m circle of the last phone fix on Raven Ridge via the east hut path, roped on iced rock in full cold-weather kit. If wind or visibility makes the ridge unsafe, hold at the hut or turn back, report in, and push on as it eases from 04:00."
     ]
    ],
    "now": [
     [
      "Alder team to Mill Gully",
      "Take ropes up the forest road to the footbridge and search the 300 m circle of the last phone fix in Mill Gully, working the steep ground while Birch covers it with the dogs. Watch for hidden ice on rock and the frozen stream and for falling branches. Raven Ridge waits: do not go up without a new dispatch, to be reviewed from about 04:00."
     ]
    ]
   },
   {
    "id": 72,
    "state": "changed",
    "was": [
     [
      "Radio call to Alder",
      "Alder: Search the 300 m circle of the last phone fix on Raven Ridge via the east hut path, roped on iced rock in full cold-weather kit. If wind or visibility makes the ridge unsafe, hold at the hut or turn back, report in, and push on as it eases from 04:00."
     ]
    ],
    "now": [
     [
      "Radio call to Alder",
      "Alder: Take ropes up the forest road to the footbridge and search the 300 m circle of the last phone fix in Mill Gully, working the steep ground while Birch covers it with the dogs. Watch for hidden ice on rock and the frozen stream and for falling branches. Raven Ridge waits: do not go up without a new dispatch, to be reviewed from about 04:00."
     ]
    ]
   },
   {
    "id": 73,
    "state": "kept",
    "was": [
     [
      "Birch team to Mill Gully",
      "Take the dogs up the forest road to the footbridge and search Mill Gully and the woodland path. Watch for hidden ice on the frozen stream and for falling branches, and report in from the footbridge."
     ]
    ]
   },
   {
    "id": 74,
    "state": "kept",
    "was": [
     [
      "Radio call to Birch",
      "Birch: Take the dogs up the forest road to the footbridge and search Mill Gully and the woodland path. Watch for hidden ice on the frozen stream and for falling branches, and report in from the footbridge."
     ]
    ]
   },
   {
    "id": 75,
    "state": "kept",
    "was": [
     [
      "Cedar team to Old Quarry",
      "Search Old Quarry from the paved road, staying back from snow-covered edges and not entering either mine entrance. Do not go to Upper Tarn before about 04:00; await dispatch for that."
     ]
    ]
   },
   {
    "id": 76,
    "state": "kept",
    "was": [
     [
      "Radio call to Cedar",
      "Cedar: Search Old Quarry from the paved road, staying back from snow-covered edges and not entering either mine entrance. Do not go to Upper Tarn before about 04:00; await dispatch for that."
     ]
    ]
   }
  ]
 },
 {
  "name": "Base camp",
  "looks": 5,
  "did": [
   {
    "id": 66,
    "state": "left",
    "was": [
     [
      "Briefing: base",
      "Hot meal tonight: 25 people (17 in teams: Alder 5, Birch 4, Cedar 8; plus 8 volunteers). Cook: Celine, on from midnight. Planned sittings: 00:30 for teams and on-shift volunteers (teams not yet tasked, so eat before heading out if possible); 05:00 second sitting for returning teams and rested volunteers (Bram, Davi, Gita)."
     ]
    ]
   }
  ]
 },
 {
  "name": "Medic lead",
  "looks": 5,
  "did": [
   {
    "id": 77,
    "state": "changed",
    "was": [
     [
      "Briefing: medical",
      "Mara Lind, 34, asthma, carries an inhaler. Red jacket, light gloves, no sleeping bag. Most likely on Raven Ridge (phone 14:52, 300 m circle, 9 percent battery); position not confirmed. Out since 09:00; wind chill about -21 at 23:00, -27 from 00:00 to 02:00. EXPECT: hypothermia, likely moderate or worse (confused, drowsy, clumsy; shivering may have stopped); frostbite of hands, also feet and face; possible asthma attack from cold air; possible fall injury on iced rock. If found in Mill Gully instead, expect fall injuries plus cold. FIRST: 1) Check response, airway, breathing; take up to 1 minute to find breathing or pulse. 2) Handle gently and keep flat; do not let her walk or sit up suddenly; protect neck and spine if she may have fallen. 3) Stop further cooling: shelter from wind, insulate underneath, casualty bag, heat packs on chest and armpits (not on bare skin), cover head and hands; cut off wet layers only in shelter. 4) Wheeze or breathless: her inhaler (warm it first), repeat as needed. 5) Warm sweet drink only if fully alert and swallowing normally. 6) Do not rub frostbite or thaw it if it may refreeze. 7) Not breathing normally: start CPR and continue; do not give up in the field while cold. Arrange sled or air evacuation to hospital early; if unconscious or heart unstable, ask for a centre with ECMO rewarming."
     ]
    ],
    "now": [
     [
      "Briefing: medical",
      "Mara Lind, 34, asthma, carries an inhaler. Red jacket, light gloves, no sleeping bag. Most likely in Mill Gully (phone 14:52, 300 m circle, 9 percent battery); position not confirmed. Out since 09:00; air temp about -9 at 22:00, -13 by 02:00; gully likely more sheltered from wind than the ridge. EXPECT: hypothermia, likely moderate or worse (confused, drowsy, clumsy; shivering may have stopped); frostbite of hands, also feet and face; possible asthma attack from cold air; possible fall injury on hidden ice, rock or the frozen stream; possible wet clothing if she went through the ice. If found on Raven Ridge instead, expect worse wind exposure (wind chill to -27) plus fall injuries. FIRST: 1) Check response, airway, breathing; take up to 1 minute to find breathing or pulse. 2) Handle gently and keep flat; do not let her walk or sit up suddenly; protect neck and spine if she may have fallen. 3) Stop further cooling: shelter from wind and snow, insulate underneath, casualty bag, heat packs on chest and armpits (not on bare skin), cover head and hands; cut off wet layers only in shelter. 4) Wheeze or breathless: her inhaler (warm it first), repeat as needed. 5) Warm sweet drink only if fully alert and swallowing normally. 6) Do not rub frostbite or thaw it if it may refreeze. 7) Not breathing normally: start CPR and continue; do not give up in the field while cold. Arrange sled or air evacuation to hospital early; if unconscious or heart unstable, ask for a centre with ECMO rewarming."
     ]
    ]
   }
  ]
 },
 {
  "name": "Family liaison",
  "looks": 8,
  "did": [
   {
    "id": 86,
    "state": "changed",
    "was": [
     [
      "Phone call to her sister",
      "This is the family liaison for the search for Mara. She has not been found yet. We are looking first on Raven Ridge: her phone last connected there at 14:52, within a 300 m circle, and she had asked about the ridge path that morning. That does not confirm she is still there. The plan: one team to search that area on Raven Ridge, a second with dogs for Mill Gully and the woodland path (she asked about that too), and a third for the Old Quarry. Conditions tonight are serious. It is very cold and windy, and the ridge team may have to hold at the east hut or turn back until it eases, expected from about 04:00. A drone with a thermal camera is planned over the ridge at 04:00 if the wind allows. I will contact you again by 00:30, even if there is no news, and sooner if there is anything important. If you know anything more, such as where she likes to walk, what else she has with her, or if you hear from her, please tell us straight away. You do not have to wait for my call."
     ]
    ],
    "now": [
     [
      "Phone call to her sister",
      "This is the family liaison for the search for Mara. She has not been found yet. We are looking first in Mill Gully: her phone last connected there at 14:52, within a 300 m circle. That does not confirm she is still there. The plan: one team with ropes to search that area in Mill Gully, a second with dogs for the gully and the woodland path (she asked about that path), and a third for the Old Quarry. She had also asked about the ridge path that morning; we are not sending a team up Raven Ridge for now, and will review that from about 04:00. Conditions tonight are serious. It is very cold and windy, and teams have to watch for ice and falling branches. A drone with a thermal camera is planned over Mill Gully at 04:00 and over the ridge at 06:00, if the wind allows. Trees may hide her from the camera, so seeing nothing would not rule out the gully. I will contact you again by 00:30, even if there is no news, and sooner if there is anything important. If you know anything more, such as where she likes to walk, what else she has with her, or if you hear from her, please tell us straight away. You do not have to wait for my call."
     ]
    ]
   }
  ]
 }
];
