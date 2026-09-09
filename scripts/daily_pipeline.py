import logging
import os
import sys
import time
from datetime import datetime, timezone

import boto3
from dotenv import load_dotenv

try:
    from runtime_utils import resolve_repo_path
    from scrape_data_v2 import main as main_scrape_data
    from scrape_todays_games import main as main_scrape_todays_games
    from execute_mcmc import main as main_execute_mcmc
    from archive_game_results import main as main_archive_game_results
except ModuleNotFoundError:
    from scripts.runtime_utils import resolve_repo_path
    from scripts.scrape_data_v2 import main as main_scrape_data
    from scripts.scrape_todays_games import main as main_scrape_todays_games
    from scripts.execute_mcmc import main as main_execute_mcmc
    from scripts.archive_game_results import main as main_archive_game_results

def setup_logging():
    log_path = resolve_repo_path("logs", "pipeline.log")
    log_path.parent.mkdir(parents=True, exist_ok=True)

    logger = logging.getLogger("webstar")
    logger.setLevel(logging.INFO)
    logger.handlers.clear()
    logger.propagate = False

    formatter = logging.Formatter(
        "%(asctime)s - %(levelname)s - %(name)s - %(message)s",
        datefmt="%Y-%m-%d %H:%M:%S",
    )

    file_handler = logging.FileHandler(log_path)
    file_handler.setFormatter(formatter)
    logger.addHandler(file_handler)

    stream_handler = logging.StreamHandler(sys.stdout)
    stream_handler.setFormatter(formatter)
    logger.addHandler(stream_handler)

    return logger


logger = setup_logging()


def run_step(step_name, func):
    logger.info("Starting step: %s", step_name)
    start_time = time.perf_counter()
    try:
        func()
    except Exception:
        logger.exception("Step failed: %s", step_name)
        raise
    elapsed = time.perf_counter() - start_time
    logger.info("Finished step: %s in %.2f seconds", step_name, elapsed)


def main():
    # Load configuration before any pipeline step accesses AWS.
    load_dotenv(dotenv_path=resolve_repo_path(".env"))
    logger.info("Starting pipeline")
    try:
        run_step("archive_game_results", main_archive_game_results)
        run_step("scrape_data_v2", main_scrape_data)
        run_step("execute_mcmc", main_execute_mcmc)
        run_step("scrape_todays_games", main_scrape_todays_games)

        logger.info("Pipeline finished")

        # Invalidate CloudFront cache, allows data to refresh
        distribution_id = os.getenv("CF_DIST_ID")
        if distribution_id:
            logger.info("Invalidating CloudFront distribution %s", distribution_id)
            boto3.client("cloudfront").create_invalidation(
                DistributionId=distribution_id,
                InvalidationBatch={
                    "Paths": {"Quantity": 1, "Items": ["/*"]},
                    "CallerReference": f"pipeline-{datetime.now(timezone.utc).isoformat()}",
                },
            )
            logger.info("CloudFront invalidation requested")
        else:
            logger.info("CF_DIST_ID not set; skipping CloudFront invalidation")

    except Exception:
        logger.exception("Pipeline failed")
        raise

if __name__ == "__main__":
    main()
