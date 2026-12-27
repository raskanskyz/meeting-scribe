// A twelve-minute planning meeting as an ASR would write it: who spoke, what,
// and for how many seconds. Dana and Omer are named; the third voice is a guest.
const L = (speaker, secs, text) => ({ speaker, secs, text });
export const MEETING = [
  L("Dana Levi", 9, "Okay, let's get started, thanks everyone for joining the planning call this morning."),
  L("Omer Katz", 11, "Sure, I have the migration notes open, the two services that still read the old orders table are billing and the export worker."),
  L("Dana Levi", 8, "Right, and the export worker only runs at night so it should be safe to move last."),
  L("Speaker 2", 12, "From the support side, we saw three tickets this week about invoices showing the wrong currency for customers in Poland."),
  L("Omer Katz", 10, "That sounds like the rounding bug we fixed in the pricing library, but the billing service pins an older version."),
  L("Dana Levi", 9, "Can you bump that version before Thursday, so the fix is already live when the freeze starts?"),
  L("Omer Katz", 7, "Yes, I will open the pull request right after this meeting and ask Noa to review it."),
  L("Speaker 2", 13, "One more thing from support, customers keep asking whether the weekly usage report can be sent as a spreadsheet instead of a pdf."),
  L("Dana Levi", 10, "We looked at that last quarter, the blocker was the report generator which builds the pdf directly from the template."),
  L("Omer Katz", 12, "If we split the generator into a data step and a rendering step, a spreadsheet export would be only a few days of work."),
  L("Dana Levi", 8, "Then let's put that on the roadmap for the next cycle and estimate it properly."),
  L("Speaker 2", 9, "Great, I will tell the three customers who asked that it is planned but not scheduled."),
  L("Omer Katz", 11, "Next topic, the on call rotation, the pager went off four times last weekend and only one of those was a real incident."),
  L("Dana Levi", 10, "Which alerts were the noisy ones, was it the disk usage warning on the staging database again?"),
  L("Omer Katz", 12, "Mostly that one, plus a health check that times out whenever the nightly backup is running on the same host."),
  L("Dana Levi", 9, "Let's move the backup to a different window and raise the disk warning threshold to eighty five percent."),
  L("Speaker 2", 8, "Would it help if support got read access to the alert dashboard so we can tell real incidents from noise?"),
  L("Dana Levi", 10, "That is a good idea, I will ask security whether a read only role is acceptable for your team."),
  L("Omer Katz", 11, "I can also write a short guide for the on call engineer listing which alerts are known to be flaky."),
  L("Dana Levi", 9, "Good, please add the guide to the wiki and link it from the pager notification itself."),
  L("Speaker 2", 12, "Switching topics, the quarterly customer survey closes on Friday and we only have forty percent of the responses we need."),
  L("Dana Levi", 10, "Do we know which segments are missing, I would worry most about the enterprise accounts in Europe."),
  L("Speaker 2", 11, "Yes, mostly enterprise, I can send a personal reminder to each account manager before the end of the day."),
  L("Omer Katz", 9, "I could add a banner inside the product for those accounts, it takes about an hour."),
  L("Dana Levi", 8, "Please do that, but only for admins, we do not want to annoy every user."),
  L("Omer Katz", 12, "Understood, admins only, and the banner disappears as soon as they click through to the survey."),
  L("Dana Levi", 10, "Now the release plan, the beta of the new dashboard is scheduled for the fifteenth and the design is not final."),
  L("Omer Katz", 13, "The charts are done but the empty states are missing, and nobody wrote the copy for the onboarding tooltips yet."),
  L("Speaker 2", 9, "I can draft the tooltip copy today if someone sends me the list of screens."),
  L("Dana Levi", 8, "I will send you the list in a few minutes, there are eleven screens in total."),
  L("Omer Katz", 11, "Performance is still a worry, the main dashboard takes almost four seconds to load with a large account."),
  L("Dana Levi", 10, "Is that the query for the activity feed, because last time that one scanned the whole events table?"),
  L("Omer Katz", 12, "Yes, I added an index on the account and the date columns in a branch and it brought the query down to two hundred milliseconds."),
  L("Dana Levi", 9, "Excellent, merge that behind the feature flag and we will measure it on staging tomorrow."),
  L("Speaker 2", 10, "Will the beta users see the old dashboard or the new one by default when they log in?"),
  L("Dana Levi", 11, "The new one only for accounts that opted in, everyone else stays on the old dashboard until the general release."),
  L("Omer Katz", 9, "We also need a way to switch back, in case somebody hits a bug during the beta."),
  L("Dana Levi", 8, "Agreed, a toggle in the profile menu, that goes on the checklist for the fifteenth."),
  L("Speaker 2", 12, "Finally, a heads up that two of our biggest customers asked for a call about the new pricing page."),
  L("Dana Levi", 10, "I can join one of them, tell me the times, but please keep the other one for the sales team."),
  L("Speaker 2", 9, "Perfect, I will propose Tuesday afternoon and Wednesday morning and send you the invite."),
  L("Omer Katz", 10, "Before we close, who owns the rollback runbook for the database migration, because it still has no owner."),
  L("Dana Levi", 11, "I will take it, I will write the first draft this week and ask you to review the commands."),
  L("Omer Katz", 8, "Sounds good, and I will test the rollback on the staging copy on Wednesday."),
  L("Dana Levi", 12, "To summarize, the pricing library bump, the on call guide, the survey banner for admins and the rollback runbook are all assigned."),
  L("Speaker 2", 7, "And I send the survey reminders and draft the tooltip copy."),
  L("Dana Levi", 9, "Exactly, thank you all, let's meet again next Monday at the same time."),
];

// A different meeting of other people about other things, for captures that
// overlap in time but are not the same meeting.
export const OTHER = [
  L("Avi Peretz", 12, "Welcome to the interview debrief, we met three candidates for the backend engineer position this week."),
  L("Michal Sharon", 14, "The first candidate was strong on system design but struggled when we asked about concurrency in the coding exercise."),
  L("Avi Peretz", 11, "I thought the second one communicated best, she explained every trade off while she was writing the solution."),
  L("Michal Sharon", 13, "Her references also mentioned that she mentors junior developers, which is exactly what the team is missing."),
  L("Yoni Barak", 12, "The third candidate asked very good questions about our deployment process and about how we handle incidents."),
  L("Avi Peretz", 10, "Salary expectations were a bit above the range, so we should check with finance before making an offer."),
  L("Michal Sharon", 15, "I would rank the second candidate first, then the third, and I would not move forward with the first one."),
  L("Yoni Barak", 11, "Agreed, and let's schedule a final conversation with the second candidate and the head of engineering."),
  L("Avi Peretz", 13, "I will email recruiting right now so they can find a slot early next week before the candidate accepts another offer."),
  L("Michal Sharon", 12, "Also please remind them to send the take home feedback, two interviewers still have not filled in the form."),
  L("Yoni Barak", 14, "Moving on to onboarding, the new designer starts on Sunday and her laptop has not arrived at the office yet."),
  L("Avi Peretz", 12, "I called the supplier this morning and they promised delivery on Thursday, so we will borrow a spare laptop until then."),
  L("Michal Sharon", 13, "I prepared a two week plan with a buddy for each day and a list of the tools she needs access to."),
  L("Yoni Barak", 11, "Please share that plan in the team channel, I want the whole group to know who is her buddy on which day."),
  L("Avi Peretz", 12, "Last topic is the offsite, we have a budget of about nine thousand dollars and two possible locations in the north."),
  L("Michal Sharon", 14, "The hotel by the lake has a conference room and a boat tour but the second place is much cheaper for the group."),
  L("Yoni Barak", 12, "Let's take a quick vote in the channel, and whichever place wins by Wednesday gets booked right away."),
  L("Avi Peretz", 9, "Perfect, thanks everyone, that is all from me for today."),
  L("Michal Sharon", 12, "One reminder, the quarterly review slides are due on Friday and I still need numbers from each of you."),
  L("Yoni Barak", 10, "I will send mine tomorrow morning, I only need to update the hiring pipeline chart."),
];

/** `lines` as segments starting at `shift` seconds */
export function segments(lines, { shift = 0 } = {}) {
  const cluster = new Map();
  let t = shift;
  return lines.map((l) => {
    if (!cluster.has(l.speaker)) cluster.set(l.speaker, `S${cluster.size}`);
    const seg = { start: t, end: t + l.secs, text: l.text, speaker: l.speaker, cluster: cluster.get(l.speaker) };
    t += l.secs;
    return seg;
  });
}

/** What another recorder's ASR makes of the same speech: every ninth word lost
 *  and every seventh sentence heard differently, as a phone across a table
 *  loses words. Times shift by `skew` seconds (the other clock). */
export function reheard(segs, skew) {
  return segs.map((s, i) => {
    const w = s.text.split(" ").filter((_, j) => (j + i) % 9 !== 8);
    if (i % 7 === 3) w.splice(1, 2, "uh", "well");
    return { ...s, text: w.join(" "), start: s.start + skew, end: s.end + skew };
  });
}
