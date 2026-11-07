@echo off
title D2 - Local Dataset Review
pushd "%~dp0.."
echo Open http://127.0.0.1:8765 - press Ctrl+C in this window to stop.
uv run --locked --no-sync py -m apps.dataset_review.main
popd
pause
