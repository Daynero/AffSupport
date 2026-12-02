#!/usr/bin/env python3
"""Report lifetime token counters for recently active local Codex sessions."""

import argparse
import json
import os
from collections import Counter
from datetime import date, datetime, time, timedelta
from pathlib import Path


def read_session(path):
    session_id = path.stem
    directory = "(unknown directory)"
    snapshot = None
    with path.open(encoding="utf-8") as log:
        for line in log:
            try:
                event = json.loads(line)
            except json.JSONDecodeError:
                continue  # A live session can end with a partially written line.
            payload = event.get("payload") or {}
            if event.get("type") == "session_meta":
                session_id = payload.get("id") or session_id
                directory = payload.get("cwd") or directory
            if event.get("type") != "event_msg" or payload.get("type") != "token_count":
                continue
            usage = (payload.get("info") or {}).get("total_token_usage")
            timestamp = event.get("timestamp")
            if usage and timestamp:
                observed = datetime.fromisoformat(timestamp.replace("Z", "+00:00"))
                snapshot = observed, usage
    if snapshot:
        return session_id, directory, *snapshot
    return None


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--days", type=int, help="Select sessions active in the last N days")
    args = parser.parse_args()
    if args.days is not None and args.days < 1:
        parser.error("--days must be positive")

    now = datetime.now().astimezone()
    today = date.today()
    monday = today - timedelta(days=today.weekday())
    since = (
        now - timedelta(days=args.days)
        if args.days
        else datetime.combine(monday, time.min).astimezone()
    )
    codex_home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex").expanduser()
    sessions = {}
    for path in (codex_home / "sessions").rglob("*.jsonl"):
        try:
            if path.stat().st_mtime < since.timestamp():
                continue
            session = read_session(path)
        except FileNotFoundError:
            continue  # A session can be archived while the report runs.
        if session:
            session_id, directory, observed, usage = session
            previous = sessions.get(session_id)
            if observed >= since and (previous is None or observed > previous[1]):
                sessions[session_id] = directory, observed, usage

    totals = Counter()
    directories = Counter()
    for directory, _, usage in sessions.values():
        totals.update({key: usage.get(key, 0) for key in (
            "input_tokens", "cached_input_tokens", "output_tokens", "total_tokens"
        )})
        directories[directory] += usage.get("total_tokens", 0)

    print(f"Lifetime tokens for {len(sessions)} sessions active since {since.isoformat()}")
    print(f"Total: {totals['total_tokens']:,}")
    print(f"Input: {totals['input_tokens']:,} (cached: {totals['cached_input_tokens']:,})")
    print(f"Output: {totals['output_tokens']:,}")
    if not sessions:
        return
    print("\nTop working directories")
    for directory, total in directories.most_common(10):
        print(f"  {total:>12,}  {directory}")
    print("\nTop sessions")
    ranked = sorted(sessions.items(), key=lambda item: item[1][2].get("total_tokens", 0), reverse=True)
    for session_id, (directory, _, usage) in ranked[:10]:
        print(f"  {usage.get('total_tokens', 0):>12,}  {session_id}  {directory}")


if __name__ == "__main__":
    main()
