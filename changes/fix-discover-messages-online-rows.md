### Fixed

- **`discover messages --online` lists the posts Telegram's search found.** It printed "98 posts found" and then
  showed none, because every kept post had to contain the whole topic as typed. A post Telegram's post search
  returned for the topic is now always listed, on every page and in later runs, with a line in `why` that says so.
  These posts are kept for 90 days from the search, apart from the 50 posts kept per channel.
- **`discover messages` finds kept posts by most of the topic's words, in other forms.** A post needs most of the
  words, in any order, and a word also matches its other forms ("чатам" finds "чаты"). `why` says which words and
  how many of them the post has.
