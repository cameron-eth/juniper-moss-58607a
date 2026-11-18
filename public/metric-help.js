export const metricHelp={
 'Rank':'Position within the selected group among qualified managers, ordered by Sleeper score. Tied scores share a rank. NR managers appear last.',
 'Manager':'Sleeper username or display name. Open a profile to view and request career history.',
 'Sleeper score':'The profile shows its score version. The current published v7 score remains active while the v8 skill model is backfilled and validated. NR scores are capped at 30. Scores are not win probabilities.',
 'Imported record':'Wins–losses–ties from imported regular-season standings across this group. These may include median-game results. Missing history is not counted as a loss.',
 'Win %':'(Wins + half of ties) ÷ imported standings games × 100.',
 'Quality wins':'Observed matchup wins over an opponent whose pre-week Elo was at least 1550 with at least 20 observed games.',
 'Titles':'Championships won in verified, resolved championship brackets. Title rate contributes 10% in published v7 and 5% in experimental v8. Unknown brackets earn no title credit until verified.',
 'Playoffs':'Playoff appearances across league-seasons with verified postseason results. Includes first-round byes. The separate achievement index accounts for playoff spots and league size.',
 'All-play W–L–T':'Compare your score with every other roster in the same league that week. In a 12-team league, the top scorer goes 11–0. Tied scores count as ties. Uses imported completed regular-season weeks, including bye-team scores.',
 'All-play %':'(All-play wins + half of all-play ties) ÷ all opponent comparisons × 100. Comparisons stay within the same league and week. This contributes to published v7; experimental v8 standardizes points against the league-week distribution instead.',
 'PF / PA':'Total points for ÷ total points against in imported eligible regular-season head-to-head matchups. Above 1 means you outscored opponents overall. Unavailable when PA is zero.',
 'Avg margin':'Average of your points minus your opponent’s points across imported eligible regular-season matchups, including losses. This is a descriptive statistic, not an extra performance-score component.',
 'Average margin in wins':'Average points won by, using only imported matchups you won. Descriptive only; see the score version on the profile for the active inputs.',
 'PF':'Points for: sum of your points in imported eligible regular-season head-to-head matchups.',
 'PA':'Points against: sum of your opponents’ points in those same matchups.',
 'Leagues / Seasons':'Distinct discovered league-seasons / distinct calendar seasons in the selected group. Some discovered leagues may still be missing results.',
 'League strength':'Historical field strength based on participant ratings before each observed week; later results cannot change earlier league scores. Descriptive context; v8 does not score opponent Elo.',
 'Coverage':'How many known league-seasons have imported records. Partial history does not mean you have played only this many career games.',
 'Winning':'Career win percentage multiplied by games / (games + 26). Short records earn less winning credit. The displayed win percentage stays unchanged.',
 'Opponents':'Historical pre-week opponent Elo contributes to published v7 and is descriptive only in experimental v8.',
 'Competition':'Experimental v8 adjusts results with opponent scoring percentile in each complete league-week. It does not also award opponent-Elo points.',
 'Normalized scoring':'Equal parts all-play percentile and a capped points z-score against that league-week distribution. Every complete week has equal weight.',
 'Schedule-adjusted performance':'Win or loss results adjusted for the opponent’s scoring percentile in the same complete league-week. Tougher schedules offset some losses; weaker schedules reduce some win credit.',
 'MaxPF efficiency':'Actual starting-lineup points divided by the best legal lineup available from that week’s roster. Missing player or lineup metadata is excluded and can withhold a score.',
 'Consistency':'Average season win percentage minus its standard deviation, bounded below by zero. Rewards sustained results across seasons.',
 'Standing':'Rank within this group, or Unranked until qualification: 26 Redraft/Keeper games, or one full completed Dynasty league season, plus sufficient core matchup coverage.',
 'Evidence confidence':'Evidence index from known record coverage, complete scoring weeks, independent season-weeks and league history. Does not change the performance score; not a probability or proof of lifetime completeness.',
 'Raw metric index':'Weighted metric contributions before conversion to Sleeper score. Weights stay fixed. All core metrics must be known; missing evidence never redistributes weight.',
 'Scoring margin':'Average normalized scoring margin across both wins and losses. Bounded 0–100; a tied scoring margin maps to 50.'
};
metricHelp['Championships']=metricHelp.Titles;
metricHelp['Playoff appearances']=metricHelp.Playoffs;
metricHelp['All-play performance']=metricHelp['All-play %'];
metricHelp['Scoring']=metricHelp['All-play %'];
metricHelp['Average margin']=metricHelp['Avg margin'];

metricHelp['Avg winning margin']=metricHelp['Average margin in wins'];

metricHelp.Confidence=metricHelp["Evidence confidence"];
