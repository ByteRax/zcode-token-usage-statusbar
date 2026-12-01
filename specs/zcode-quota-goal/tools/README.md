# Optional read-only probe

`python3 tools/inspect_readonly.py --asar "<actual app.asar>" --db "<resolved SQLite file>"`

`--scan` optionally reads bounded packed JavaScript/JSON bytes to locate fixed keyword occurrences, with `--max-scan-mib` (default 128, maximum 512). It prints only index metadata, SHA256, candidate relative paths and hit offsets, not source text or credentials. It hashes the entire asar (can be slow); no source extraction, no network, no database rows, no application changes. Run from a trusted local environment with your own authorized files. Review output before sharing (entry/table names can be environment-specific). Do not commit output or raw asar/database. Missing/unsupported file returns unavailable and exit 1. Scan may be incomplete; a hit does not prove that code executed. Use the actual project reader and G1 verification for deeper analysis. No need to run this utility when equivalent trusted local tools are already available.
