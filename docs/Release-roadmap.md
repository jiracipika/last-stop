# Last Stop release roadmap

1. **Driving playtest.** Record the three-gate approach and escape at both sites with keyboard and controller where supported. Measure missed gates, stalls and collision recoveries. Tune braking and steering against repeat runs with novice drivers.
2. **Crew mobility.** Playtest the shared rider slot with crews of two and four. Compare salvage runs, chase escapes and first-person comfort. Add dedicated rolling audio, push animations and surface-specific handling after measuring the current speed advantage.
3. **Environment art.** Give each site its own landmark silhouettes, signage and wear patterns. Capture fixed-camera comparisons in low and high quality. Check doors, loot and routes for readability during blackout.
4. **Release candidate.** Exercise full shifts, reconnects, local hosting and round transitions across desktop browsers. Profile frame times on integrated graphics and under simulated network jitter. Resolve progression blockers and verify a rollback build before publishing.

## Release candidate checks

- Run the manual-throttle regression for both sites with a full crew. Check the three gates fire in order and the van parks before the stall fallback.
- In a two- and four-player session, compare boots, skates and board on the same route. Record arrival time, missed pickups, and whether the rider can easily escape a chase. Carrying cargo should remove the speed advantage.
- Use the same camera positions for low/high comparisons of the motel sign, outdoor approach, screen tower, and a salvage room during blackout. Check that navigation cues and interaction targets remain readable.
- Record a full arrival-to-escape run with keyboard, including brake, reverse and a missed-gate recovery. Record controller runs when controller support is available. Capture frame times and correction spikes under network jitter and on integrated graphics.
- Before deploying, save the last verified web deployment and matching server revision. Stage both new builds together. Smoke-test local solo, two-client matchmaking, reconnect, and a complete shift on staging. If matchmaking or progression breaks on release, restore the previous web deployment and matching server revision together, then repeat the smoke test.
