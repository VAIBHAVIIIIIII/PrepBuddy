# Where the master syllabus comes from

Fetched on 2026-12-10. The files in this folder (`physics.txt`, `chemistry.txt`, `mathematics.txt`, `biology.txt`)
are the master list. Chapter and topic names and the keywords before `+` follow the official wording; words after
`+` are extra matching words (common problem vocabulary) added to help the keyword matcher and are not topics.

| Code | Exam | Document | Where | SHA-256 of the PDF |
|---|---|---|---|---|
| M | JEE Main 2027 | "Syllabus for JEE (Main) - 2027", NTA (linked as "Syllabus" on jeemain.nta.nic.in, Oct 2026) | https://cdnbbsr.s3waas.gov.in/s3f8e59f4b2fe7c5705bf878bbd494ccdf/uploads/2026/10/20261024683680768.pdf | `823ec5afaf30f19d4f0dc375159d8b843b944633e4edda58c9d910c145c32ccd` |
| A | JEE Advanced 2026 | "JEE (Advanced) 2026 Syllabus", IIT Roorkee ("remains the same as JEE Advanced 2025") | https://jeeadv.ac.in/documents/jee-advanced-2026-syllabus.pdf, read from the Internet Archive copy of 2025-12-15, because jeeadv.ac.in now shows the 2027 site, which has no syllabus yet | `6dbc2abd1ab37e8f333dcc69020fcc8650de35b8f077acc7c8567d23a5373141` |
| N | NEET (UG) 2026 | "Syllabus for NEET (UG)-2026 Examination", NMC, published by NTA (Jan 2026) | https://cdnbbsr.s3waas.gov.in/s37bc1ec1d9c3426357e69acd5bf320061/uploads/2026/01/202601081066816297.pdf | `8b16375b6143a29743d3392915bbed0f886d3764f2f2d17932faa0b852a3a089` |
| C | MHT CET 2026 | "CET Syllabus and its Marking Scheme ... MHT-CET 2026", State CET Cell, Maharashtra (page 1) | https://cetcell.mahacet.org/wp-content/uploads/2023/12/Syllabus-Technical-2026.pdf | `41adf291dbcf4b68e82d106e25d1c00f5770afcd9fdf9dd69303ba35a7aab39c` |

## How the tags were made, and what to check

- **JEE Main and NEET Physics and Chemistry** use the same 20 units with the same text; the only difference found by
  comparing the two documents word by word is that NEET's Kinematics adds "scalars and vectors, vector addition and
  subtraction, scalar and vector products, unit vector, resolution of a vector" (topic *Scalars and vectors*).
  Chapters for these two subjects follow those units.
- **JEE Advanced** groups the same content differently. Each JEE Advanced paragraph was placed in the matching
  chapter; where JEE Advanced has something JEE Main does not (Doppler effect, black body radiation, damped and
  forced oscillations, RC/LR circuits, X-rays, catalysis, solid state, gases and liquids, surface chemistry,
  hydrogen, s-block, group-wise p-block, metallurgy, environmental chemistry, polymers, chemistry in everyday life,
  logarithms, planes in 3D, triple products, trigonometric equations) it is a separate topic tagged A (and C where
  the CET list includes it). JEE Advanced has no electronic devices, logic gates, magnetic materials or periodic-table
  chapter, so those topics are not tagged A.
- **MHT CET is the part to verify.** The official CET document lists only the Std XI chapters (Physics: Vectors,
  Error Analysis, Motion in a plane, Laws of Motion, Gravitation, Thermal properties of matter, Sound, Optics,
  Electrostatics, Semiconductors; Chemistry: Some basic concepts, Structure of atom, Chemical bonding, Redox
  reactions, Elements of group 1 and 2, States of matter, Adsorption and colloids, Hydrocarbons, Basic principles of
  organic chemistry, Chemistry in everyday life; Mathematics: Trigonometry II, Straight line, Circle, Probability,
  Complex numbers, Permutations and combinations, Functions, Limits, Continuity, Conic section; Biology:
  Biomolecules, Respiration and energy transfer, Human nutrition, Excretion and osmoregulation). For Std XII it says
  "the whole syllabus of Std XII of 2025-26 prescribed by SCERT Maharashtra" and names no chapters. The Std XII tags
  (C on Class 12 chapters) were made from the Maharashtra State Board Std XII textbook chapter lists as I know them,
  **not from a fetched document** (the Balbharati e-book site needs its form pages). Please check them against the
  Std XII textbooks at https://books.ebalbharati.in. In particular, the topics tagged C only — *Pair of straight lines,
  Mathematical logic, Linear programming, Nanochemistry, Plant water relations and mineral nutrition, Human
  nutrition, Enhancement of food production* — come from those chapter lists. Std XI topics outside the CET list
  (for example Units and dimensions, Elasticity, Work-energy (tagged C as part of Laws of Motion), Sets, Quadratic
  equations, Sequences, Binomial theorem, Statistics, Periodic table, Hydrogen, Photosynthesis, Locomotion) were
  judged chapter by chapter; Work, energy and power, Collisions and Motion in a straight line are tagged C because
  the Maharashtra Std XI chapters *Laws of Motion* and *Motion in a plane* include them.
- Practical/experimental units are tagged for the exams whose documents list them (Main, NEET, Advanced).

To change the list, edit these files and restart the server: the master table (`data/syllabus.db`) is rebuilt and
every institute's topics are updated. A topic's id is made from its subject, chapter and name, so renaming one
gives it a new id; write the old id in braces after the name, `Topic name {old.id} | ...`, to keep questions
attached.
