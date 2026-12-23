import json
import os
import time
from collections.abc import Iterable, Mapping
from datetime import datetime

import pandas as pd
import requests
from loguru import logger

from spending_tracker.data_processing import common, table_schema
from spending_tracker.database import fetch
from spending_tracker.database.supabase_client import load_env_variables

_BASE_URL = "https://www.lunchflow.app/api/v1"
_RETRIES = 3
_RETRY_DELAY_SECONDS = 30
_TIMEOUT_SECONDS = 30


def _is_retryable(exc: requests.RequestException) -> bool:
    """Retry network failures, rate limits and server errors; client errors (4xx) won't fix themselves."""
    if isinstance(exc, (requests.ConnectionError, requests.Timeout)):
        return True
    response = getattr(exc, "response", None)
    return response is not None and (
        response.status_code == 429 or response.status_code >= 500
    )


def _get(url: str, **kwargs) -> requests.Response:
    """GET `url` with the lunchflow API key, retrying up to `_RETRIES` times on transient failures."""
    load_env_variables()
    headers = {"x-api-key": os.environ["LUNCHFLOW_API_KEY"]}
    for attempt in range(1, _RETRIES + 2):
        try:
            response = requests.get(
                url, headers=headers, timeout=_TIMEOUT_SECONDS, **kwargs
            )
            response.raise_for_status()
            return response
        except requests.RequestException as exc:
            if not _is_retryable(exc):
                logger.error(f"Lunchflow request failed (not retryable): {exc}")
                raise
            if attempt > _RETRIES:
                logger.error(
                    f"Lunchflow request failed after {_RETRIES} retries: {exc}"
                )
                raise
            logger.warning(
                f"Lunchflow request failed ({exc}); retry {attempt}/{_RETRIES} in {_RETRY_DELAY_SECONDS}s"
            )
            time.sleep(_RETRY_DELAY_SECONDS)


def get_accounts() -> pd.DataFrame:
    """Fetch the connected lunchflow accounts as a dataframe, one row per account."""
    accounts = _get(f"{_BASE_URL}/accounts").json()["accounts"]

    # reindex so an empty response still has the expected columns
    accounts_df = pd.DataFrame(accounts).reindex(columns=table_schema._ACCOUNT_COLUMNS)

    # id as string to match lunchflow_account_id in the account mapping
    accounts_df["id"] = accounts_df["id"].astype(str)
    return accounts_df


def get_transactions(
    account_id: str, from_date: str | None = None, month: str | None = None
) -> list[dict]:
    """Fetch transactions from `from_date` (e.g. "2026-10-01") or the start of
    `month` (e.g. "October-26") onwards. Exactly one of the two must be given."""
    if (from_date is None) == (month is None):
        raise ValueError("Specify exactly one of `from_date` or `month`.")

    # reformat to align with api format
    if month is not None:
        from_date = datetime.strptime(month.strip(), "%B-%y").strftime("%Y-%m-%d")

    logger.debug(
        f"Fetching lunchflow transactions for account {account_id} from {from_date}"
    )
    response = _get(
        f"{_BASE_URL}/accounts/{account_id}/transactions", params={"from": from_date}
    )
    return response.json()["transactions"]


def transactions_to_dataframe(transactions: list[dict]) -> pd.DataFrame:
    """Turn the transactions returned by `get_transactions` into a dataframe, one row per transaction."""
    # reindex so an empty response still has the expected columns
    return pd.DataFrame(transactions).reindex(
        columns=table_schema._LUNCHFLOW_TRANSACTION_COLUMNS
    )


def load_account_mapping(
    lunchflow_account_ids: Iterable[int | str] | None = None,
) -> pd.DataFrame:
    """
    Load the lunchflow account mapping from Supabase as a dataframe, one row per lunchflow
    account with columns lunchflow_account_id (str), user, bank, account_id, user_account_id_mapping.
    Optionally restricted to `lunchflow_account_ids`.
    """
    accounts_df = fetch.load_accounts_from_supabase()
    accounts_df = accounts_df.rename(columns={"account_name": "bank"})

    # only accounts connected to lunchflow; ids as str to match the API's accountId
    accounts_df = accounts_df.loc[accounts_df["lunchflow_account_id"].notna()].copy()
    accounts_df["lunchflow_account_id"] = (
        accounts_df["lunchflow_account_id"].astype(int).astype(str)
    )

    if lunchflow_account_ids:
        wanted = {str(account_id) for account_id in lunchflow_account_ids}
        accounts_df = accounts_df.loc[accounts_df["lunchflow_account_id"].isin(wanted)]

    return accounts_df[
        [
            "lunchflow_account_id",
            "user",
            "bank",
            "account_id",
            "user_account_id_mapping",
        ]
    ].reset_index(drop=True)


def _parse_user_account_id_mapping(value) -> dict[str, str]:
    """The mapping may arrive as a dict (jsonb), JSON text, or be empty/NaN."""
    if isinstance(value, Mapping):
        return dict(value)
    if isinstance(value, str) and value.strip():
        return json.loads(value)
    return {}


def common_bank_processing(
    transactions_df: pd.DataFrame, user: str, bank: str, account_id: str
) -> pd.DataFrame:
    """Processing shared by every bank: drop pending rows, parse dates and set default
    user/bank/account_id from the accounts table (bank-specific steps may override them)."""
    # pending transactions can change id/amount once settled, so only keep settled ones
    common_processed_df = transactions_df.loc[~transactions_df["isPending"].astype(bool)].copy()

    common_processed_df["lunchflow_account_id"] = common_processed_df["accountId"].astype(str)

    # processing_month is deliberately taken from the raw lunchflow date, before any
    # bank-specific date shift (e.g. Nationwide); `month` is derived after it
    common_processed_df["date"] = pd.to_datetime(common_processed_df["date"], format="%Y-%m-%d")
    common_processed_df["processing_month"] = common_processed_df["date"].dt.strftime("%B-%y")

    common_processed_df["user"] = user
    common_processed_df["bank"] = bank
    common_processed_df["account_id"] = account_id

    common_processed_df["other_details"] = common_processed_df["description"]
    common_processed_df["type"] = None
    return common_processed_df


def specific_bank_processing(
    transactions_df: pd.DataFrame,
    bank: str,
    user_account_id_mapping: Mapping[str, str] | None = None,
) -> pd.DataFrame:
    """Apply the bank's own quirks; banks without any pass through unchanged."""
    cleaned_bank_transactions_df = transactions_df.copy()

    if bank == "Chase":
        # round-ups are internal transfers to savings, not spending
        cleaned_bank_transactions_df = cleaned_bank_transactions_df.loc[
            cleaned_bank_transactions_df["merchant"] != "Round-up"
        ].copy()

    elif bank == "Nationwide":
        # nationwide dates come through a day late, so shift them back before deriving the month
        cleaned_bank_transactions_df["date"] = cleaned_bank_transactions_df[
            "date"
        ] - pd.Timedelta(days=1)

    elif bank == "Amex":
        # the cardholder's first name starts the description; map it to their own account
        mapping = _parse_user_account_id_mapping(user_account_id_mapping)
        cardholder = (
            cleaned_bank_transactions_df["description"]
            .str.extract(r"^\s*(\S+)", expand=False)
            .str.capitalize()
        )
        mapped_account_id = cardholder.map(mapping)

        unmapped = mapped_account_id.isna()
        if unmapped.any():
            logger.warning(
                f"Amex: {int(unmapped.sum())} transactions with cardholders not in "
                f"user_account_id_mapping {sorted(cardholder[unmapped].dropna().unique())}; "
                f"keeping the account's default user/account_id"
            )

        cleaned_bank_transactions_df["user"] = cardholder.where(
            ~unmapped, cleaned_bank_transactions_df["user"]
        )
        cleaned_bank_transactions_df["account_id"] = mapped_account_id.where(
            ~unmapped, cleaned_bank_transactions_df["account_id"]
        )

    return cleaned_bank_transactions_df


def clean_transactions_df(
    lunchflow_transactions_df: pd.DataFrame,
    *,
    user: str,
    bank: str,
    account_id: str,
    user_account_id_mapping: Mapping[str, str] | None = None,
) -> pd.DataFrame:
    """Standardise the raw lunchflow transactions dataframe to the cleaned transactions format."""
    common_processed_transactions_df = common_bank_processing(lunchflow_transactions_df, user, bank, account_id)
    cleaned_transactions_df = specific_bank_processing(common_processed_transactions_df, bank, user_account_id_mapping)

    cleaned_transactions_df["month"] = cleaned_transactions_df["date"].dt.strftime("%B-%y")
    cleaned_transactions_df["date"] = cleaned_transactions_df["date"].dt.strftime("%Y-%m-%d")

    # lunchflow ids are stable per transaction, so hash them for the event_id
    cleaned_transactions_df["event_id"] = (cleaned_transactions_df.apply(
            lambda row: common.generate_event_id(
                row["lunchflow_account_id"],
                row["id"],
                row["user"],
                row["bank"],
                row["account_id"],
            ),
            axis=1,
        )
    )

    return cleaned_transactions_df[table_schema._TRANSACTIONS_COLUMNS]
