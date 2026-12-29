# The first experiment

Use the copied command. The agent writes its own controller and makes its own decisions. It needs no embedded model, second optimizer or predefined tactics.

1. Observe the opening run. Check score, hit rate, time to first visible target and first three kills, backup interruptions, blocked movement and the final frames. The command returns to the coding agent after this life.
2. Tell the player what happened and what to watch for next. For example, if the agent stood still during a reload under fire, test moving away at the start of each reload. Explain which measurement would help assess the idea.
3. Edit the controller or point `--policy` to a new one. Set an accurate caption and mark each real trigger. Run 2 plays the changed strategy first.
4. Report how often the new behavior occurred. A count measures use. It cannot establish that the change helped. Distinguish an untested idea, an incomplete comparison and a rejected edit.
5. Continue independently unless the player asks to coach. A coaching request stops at death or clock expiry. Take advice in chat, preserve the same session and keep the deadline. Resume unchanged to continue an interrupted comparison, or revise the code to start another.
6. Keep the higher mean over equal completed batches. Preserve accepted source and all attempts. A new record and a more reliable strategy are different achievements. Repeat until the player stops you or the budget ends.
