import json

import pandas as pd
from supabase import Client

# Columns stored as jsonb in Supabase. In accounts.csv they hold JSON text,
# which must be parsed to dicts before upload or Supabase stores a JSON string.
_JSON_COLUMNS = ["user_account_id_mapping"]


def _parse_json_cell(value):
    """JSON text -> dict; dicts pass through; empty/NaN -> None."""
    if isinstance(value, dict):
        return value
    if isinstance(value, str) and value.strip():
        return json.loads(value)
    return None


def upload_accounts_to_db(accounts_df: pd.DataFrame, supabase_client: Client) -> dict:
    """Upload accounts to the database."""
    accounts_df = accounts_df.copy()
    for column in _JSON_COLUMNS:
        if column in accounts_df.columns:
            accounts_df[column] = accounts_df[column].map(_parse_json_cell)

    records = (
        accounts_df.astype(object)
        .where(accounts_df.notna(), None)
        .to_dict(orient="records")
    )
    response = (
        supabase_client.table("accounts")
        .upsert(records, on_conflict="account_id")
        .execute()
    )

    return response
