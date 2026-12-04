### Fixed

- **A `tg serve` unit that keeps crashing now stops and alerts you.** Its systemd unit gets `StartLimitIntervalSec=1800`
  and `StartLimitBurst=20`: past 20 starts in 30 minutes systemd stops it in the failed state and runs `OnFailure=`
  (`wirecat-alert@`, where installed). Before, a serve that crashed at once restarted every 30 seconds forever.
  `tg <profile> server start` and `restart` clear the counter. Run `tg <profile> server install` once to rewrite the
  unit. tg moves to cli-core 3.13.0 and cli-base 3.2.8.

### Security

- **cross-spawn 7.1.1** (GHSA-w3gc-668g-rf8f, high: command injection on Windows when the command is not a plain
  program name or path), through cli-base 3.2.8. cli-base 3.2.5 pinned cross-spawn 7.1.0.
