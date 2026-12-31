# How it works

How a chance is made, how it is tested and how far to trust it. From [The parts](#the-parts) on, it is for people who run or build software. Each claim leads to the test that shows it, [at the end](#where-this-is-shown). **All of it was tried on made-up companies only.** Nobody has used ChurnGrid on the data of a real firm yet.

## How a chance is made

Say you want to know who will leave within 90 days.

1. **It goes back in time.** ChurnGrid picks 24 days in the past, a month apart. For each it works out what was known about each client on that day, and what then happened in the 90 days after.
2. **It turns records into facts**, such as "days since the last contract" or "tickets in the last 90 days". Nothing dated on that day or later is used.
3. **It looks for patterns** that came before clients left. It tries up to three well-known methods (boosted trees, a random forest and logistic regression). The one that puts clients in the best order on the test wins.
4. **It sets the chances right.** If it says 30% for a group of clients, about 30 in 100 of them should leave. A last step corrects the chances until they mean this.
5. **It asks the same about today.** The facts of today are worked out by the very same steps, so a score is made in the way that was tested.

What is not known stays unknown. ChurnGrid never fills in a blank with a guess. It learns what blanks mean, as it does for any other value.

## How it is tested

A model always looks good on what it has learned from. So ChurnGrid keeps back the latest quarter of the days, and does not learn from them. When few clients left lately it keeps back more, up to half. Between the two it leaves a gap as long as the window. Otherwise it would learn from what happened during the test. If there are no dates to go by, it keeps back a quarter of the clients instead.

Then it asks: of the riskiest tenth, how many really left? The page of a version shows three figures beside each other:

- **This version.**
- **By chance**, as if you had picked clients without looking.
- **A simple rule**, such as sorting by the days to the renewal. If one column does as well, you do not need a model, and the page says so.

On the made-up firm that comes with ChurnGrid, the test counts each client once for every month. Of the riskiest 274 of these, about 34 really left. By chance it would be 8, and with a simple rule 15. There were 81 to find, so it missed 47. [Trying ChurnGrid](TRYING.md) shows how to get these figures yourself.

In one word, a version is **Good**, **Useful**, **Weak** or **No better than guessing**. The word comes from pairs: take one client who left and one who stayed. In how many of 100 such pairs did the first have the higher chance? Guessing gets 50. From 58 on it is Weak, from 68 Useful, and from 80 Good. A short test needs more than 58, because luck alone can reach that. What is no better than guessing cannot be put live. With fewer than 10 clients who left in the test, it says **Too few to judge** instead. It is untested, which is not the same as wrong. You can put it live once you confirm that you know this, and beside its scores ChurnGrid then says so, until a version that could be tested has scored everyone.

After the test, the chosen method learns once more from every month, the latest ones too. The figures on the page stay those from before, because the newer ones could not be tested.

## What a leak is

A leak is a column that gives the answer away. "Reason for leaving" is filled in only once a client has gone. A model that sees it looks perfect in its test and is useless on the day you need it, because for today's clients the column is empty.

ChurnGrid looks for leaks before it trains. If one fact alone tells those who left from those who stayed in more than 95 of 100 pairs, it stops. Nobody can allow it. Leave the column out, or say in the data map when it became known. From 85 on it warns.

**It cannot find every leak.** A weaker one can pass. Be careful with a result that looks too good, and read "What drives it" on the page of the version. If something there is only known after a client has left, leave it out.

## What the reasons mean

Each fact gets points for how far it moves this one chance up or down, compared with what is usual. They are worked out exactly and not estimated (Shapley values), and they add up to the chance.

They say what the model goes by. They do not say why a client leaves. Two things that always come together share their points, and a cause that is in no table cannot show.

## What "8 times in 10" means

The revenue forecast gives one figure and a range. If you wrote down such a range many times and looked back later, the true figure should have been inside it 8 times in 10. **So 2 times in 10 it is outside.** That is deliberate: a range that always holds the truth would be too wide to be of use.

On made-up companies we measured between 77 and 92 times in 100, depending on the company. The range is made from how far the same version missed in its own tests. It knows nothing of what has never happened before, such as a new rival. When one client brings in 30% of the money or more, no range is honest, so the page gives two figures: with that client and without.

"Did it work?" is stricter. It says that contact is linked to a result only when chance alone would show such a difference less than 1 time in 20.

## What the limits are

- **It needs history.** At least 100 clients, 30 who left and 30 who did not. Below 100 who left it says "Low confidence".
- **The test flatters it a little.** The best of up to three methods is chosen by the same test that gives the figures.
- **It only sees what is in the data.** Of the 154 who had left the made-up firm by its first files, 34 left for no reason that shows anywhere. Nobody could have found those.
- **It expects tomorrow to be like yesterday.** After a new price list or a merger, old patterns may not hold. Monitoring compares your data with what the version learned from, and past chances with what happened. It takes a full window before it can tell.
- **It can be worse for some groups**, such as one sector. The page of a version names one that stands out. With few who left, it says that there are too few to tell.
- **It shows links, not causes.** This goes for reasons, and for "Did it work?".
- **A chance is about many clients.** Of ten clients at 30%, about three leave. It cannot say which.
- **A person decides.** ChurnGrid contacts nobody. Do not use it alone to decide something that weighs heavily on a person.

## The parts

```mermaid
flowchart TB
  person([A person in a browser])
  other([Your other systems])
  outside[(Your databases, HubSpot<br>and other services)]

  subgraph machine[One installation]
    front[Front door]
    console[Console<br>the website]
    api[API<br>checks who may do what]
    worker[Worker<br>runs the long jobs]
    engine[Engine<br>learns and scores<br>no way out]
    reader[Reader<br>opens files and databases<br>shut in]
    guard[Guard<br>checks all that goes out]
    db[(Database)]
    files[(Encrypted files)]
  end

  person --> front
  other --> front
  front --> console
  front --> api
  console --> api
  api --> db
  api --> engine
  api --> reader
  worker --> db
  worker --> engine
  worker --> reader
  worker --> guard
  api --> guard
  reader --> guard
  engine --> files
  reader --> files
  guard --> outside
```

- **Console and API** are what people and other systems talk to. The API checks each request against the role or the key.
- **The worker** takes long jobs from a queue in the database: copying, training, scoring, emails, erasing. If it stops in the middle, the job carries on later.
- **The reader** opens files that nobody can trust, in a program of its own for each.
- **The engine** prepares, learns, scores and explains. It has no accounts, no lasting secrets and no way out. It is in a repository of its own, `churngrid-engine`.
- **The guard** checks each address before anything leaves. The programs that hold your data have no other way out.
- **Beside them**, a backup runs every two minutes and is tried out once a month. The worker and the API also use the encrypted files, which the picture leaves out.

[Security](../SECURITY.md) says what this protects, and [Speed and failure](SPEED.md) what happens when a part is down.

## Where this is shown

Files under `tests/` are in the repository `churngrid-engine`.

| Claim                                                                                             | Test                                                                                                     |
| ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Nothing dated on the day or later changes a fact                                                  | `tests/test_time.py`, `test_nothing_from_the_day_on_changes_a_fact`                                      |
| One client alone is worked out as among all                                                       | `tests/test_time.py`, `test_one_record_alone_is_the_same_as_among_others`                                |
| The test uses later months, with a gap                                                            | `tests/models/test_training.py`, `test_tests_on_later_months_with_a_gap`                                 |
| Chances mean what they say: no group is off by 5 points or more                                   | `tests/models/test_training.py`, `test_chances_mean_what_they_say`                                       |
| Outcomes made by drawing lots are no better than guessing                                         | `tests/models/test_training.py`, `test_random_outcomes_are_no_better_than_guessing`                      |
| The published figures are from before it learned from every month                                 | `tests/models/test_training.py`, `test_published_results_come_from_before_the_refit`                     |
| A column that follows from the answer is found                                                    | `tests/test_checking.py`, `test_a_column_that_follows_from_the_outcome`                                  |
| The points add up, on 10,000 rows                                                                 | `tests/models/test_reasons.py`, `test_parts_add_up_on_ten_thousand_rows`                                 |
| The forecast's range holds the truth 8 times in 10, or 75 to 95 in 100 over 250 made-up companies | `tests/watching/test_forecast.py`, `test_the_range_holds_the_truth_eight_times_in_ten`                   |
| "Did it work?" finds nothing where nothing is: at most 5 in 100 look helped                       | `tests/watching/test_impact.py`, `test_nothing_is_found_where_nothing_is`                                |
| It finds a strong effect in most companies                                                        | `tests/watching/test_impact.py`, `test_a_strong_effect_is_found_in_most`                                 |
| A planted change in the data is noticed, and an ordinary month is not                             | `tests/watching/test_past_and_drift.py`, `test_a_planted_change_is_noticed_and_an_ordinary_month_is_not` |
