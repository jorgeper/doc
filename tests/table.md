Two tables, a wide one and a small one.

| Command | What it does |
|---|---|
| `make setup` | Guided setup of the app key (writes `Config/Secrets.xcconfig`). |
| `make device` | Build and install on a connected phone (needs `Config/Local.xcconfig`). |
| `make uitest` | Smoke tests in the simulator (`APP_SIM` picks the simulator; default `Phone 18 Pro`). They are simulator-only: on a device the `net.example.app.uitests` bundle would need its own ID. |
| `make diagnostics` | Print `diagnostics.json` from the app on a connected phone. |

> **Installs expire after 7 days.** Run `make device` again.

| Day | Miles |
|-----|------:|
| Sat | 9 |
| Sun | 4 |
