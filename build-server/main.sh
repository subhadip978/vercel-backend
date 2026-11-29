#!/bin/bash
set -e

SOURCE_TYPE=${SOURCE_TYPE:-GIT}

if [ "$SOURCE_TYPE" = "AI" ]; then
  echo "AI Source mode detected. Preparing workspace without git clone..."
  mkdir -p /home/app/output
else
  # The API server injects GIT_URL dynamically as an environment variable when spinning up the task.
  # Validate that the environment variable exists
  if [ -z "$GIT_URL" ]; then
    echo "Error: GIT_URL environment variable is not set."
    exit 1
  fi

  echo "Cloning repository: $GIT_URL"
  git clone "$GIT_URL" /home/app/output

  echo "Clone complete."
fi

# Execute the built TypeScript script
exec node dist/script.js
