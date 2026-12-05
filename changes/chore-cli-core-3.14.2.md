### Fixed

- **A `tg` MCP entry survives a Node upgrade with nvm.** `tg <profile> mcp add` and `tg <profile> mcp config` named
  nvm's Node for one exact version (`~/.nvm/versions/node/v24.19.0/bin/node`), so the entry broke once that version
  was uninstalled. When the stable link `~/.local/share/wirecat/node` leads to the Node that runs tg, the entry now
  names the link, as the `tg serve` unit does. Run `tg <profile> mcp add <client>` once to rewrite an entry. tg moves
  to cli-core 3.14.2.
