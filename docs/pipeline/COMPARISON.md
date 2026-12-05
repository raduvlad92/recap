# Old vs new pipeline, same videos (5 December 2026)

There are 9 pilot videos that both pipelines analysed. The new pipeline uses takeaways `tk2`, keywords `kw1` and checker `ck3`. An agent hand-labelled each published item as supported or not against the transcript; the labels are in [PHASE-2-TEST-SET.json](PHASE-2-TEST-SET.json). Codex (ProjectManager lane TA) did the labelling, and this summary is trimmed from its draft PR #103.

| | Old pipeline | New pipeline |
|---|---:|---:|
| Takeaways per video | 1.56 | **2.56** |
| Takeaways supported by the transcript | 9 of 14 (64%) | **17 of 23 (74%)** |
| Keywords supported by the transcript | 92 of 135 (68%) | **99 of 108 (92%)** |
| AI and transcript cost per video | $0.144 | **$0.036** |
| Upload or discovery to first checked item (median) | about 65 hours | **under 30 minutes** |

**Result:** the new pipeline wins on all four measures set in decision 1: accuracy, coverage, cost and time.

The new pipeline also covered a tenth video that the old one hadn't reached yet: 5 takeaways and 14 keywords, while the old pipeline waits for its 19:00 UTC run.

**Known weak spots in the new output:**
- One takeaway blurred a prediction into a fact.
- One accepted a mis-transcribed decimal price.
- One video (Fosi C3) had no fully supported takeaway.

These go into checker `ck4` (see [PLAN](../../PLAN.md)).

**Caveats:**
- It's a small sample, labelled by one agent, not by the founder.
- Eight of the old pipeline's takeaways came from a December replay.

The labelled set grows with founder labels. Before changing a reader-visible model or prompt, compare versions on it.
