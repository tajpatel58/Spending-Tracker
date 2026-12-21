/**
 * transactions-api.js
 * ---------------------------------------------------------------------
 * Writes edits made in the dashboard (category, Holiday sub-category,
 * merchant name, amount, date, split, hide) back to Supabase. Each function updates the transactions_metadata
 * row for one transaction and throws on failure, so the caller can undo
 * its optimistic UI update (see table.js).
 * ---------------------------------------------------------------------
 */

import { supabaseClient } from './auth.js';

/**
 * Sets a transaction's category, and with `subCategory` (a Holiday
 * sub-category, or null to clear it) its sub-category in the same write.
 */
export async function updateTransactionCategory(transactionId, categoryId, subCategory) {
  const changes = { manual_category: categoryId };
  if (subCategory !== undefined) changes.manual_sub_category = subCategory;
  const { error } = await supabaseClient
    .from('transactions_metadata')
    .update(changes)
    .eq('event_id', transactionId);

  if (error) throw error;
}

/**
 * Sets a Holiday transaction's sub-category (e.g. 'flights', from the
 * Trips page). Passing null clears it, so it's back to be sorted.
 */
export async function updateTransactionSubCategory(transactionId, subCategory) {
  const { data, error } = await supabaseClient
    .from('transactions_metadata')
    .update({ manual_sub_category: subCategory })
    .eq('event_id', transactionId)
    .select('event_id');

  if (error) throw error;
  if (!data?.length) throw new Error(`No metadata row found for transaction ${transactionId}`);
}

/** Renames a transaction's merchant. */
export async function updateTransactionMerchant(transactionId, merchant) {
  const { data, error } = await supabaseClient
    .from('transactions_metadata')
    .update({ manual_merchant: merchant })
    .eq('event_id', transactionId)
    .select('event_id');

  if (error) throw error;
  if (!data?.length) throw new Error(`No metadata row found for transaction ${transactionId}`);
}

/** Overrides a transaction's amount. */
export async function updateTransactionAmount(transactionId, amount) {
  const { data, error } = await supabaseClient
    .from('transactions_metadata')
    .update({ manual_amount: amount })
    .eq('event_id', transactionId)
    .select('event_id');

  if (error) throw error;
  if (!data?.length) throw new Error(`No metadata row found for transaction ${transactionId}`);
}

/**
 * Overrides a transaction's date ('YYYY-MM-DD'). Passing null clears the
 * override so the bank's original date is used again.
 */
export async function updateTransactionDate(transactionId, date) {
  const { data, error } = await supabaseClient
    .from('transactions_metadata')
    .update({ manual_date: date })
    .eq('event_id', transactionId)
    .select('event_id');

  if (error) throw error;
  if (!data?.length) throw new Error(`No metadata row found for transaction ${transactionId}`);
}

/**
 * Sets who a transaction's spend belongs to: fractions keyed by person
 * that add up to 1, e.g. { Taj: 0.4, Radhika: 0.6 }, and whether the
 * others have paid the account's owner back (`settled`). Passing null
 * clears the split, so it's all the account owner's again.
 */
export async function updateTransactionSplit(transactionId, split, settled = false) {
  const { data, error } = await supabaseClient
    .from('transactions_metadata')
    .update({ manual_split: split ? { shares: split, settled } : null })
    .eq('event_id', transactionId)
    .select('event_id');

  if (error) throw error;
  if (!data?.length) throw new Error(`No metadata row found for transaction ${transactionId}`);
}

/** Marks one or more transactions as hidden so they drop out of the dashboard. */
export async function hideTransactions(transactionIds) {
  const { error } = await supabaseClient
    .from('transactions_metadata')
    .update({ hidden: true })
    .in('event_id', transactionIds);

  if (error) throw error;
}

/** Brings hidden transactions back (used by Undo after hiding). */
export async function unhideTransactions(transactionIds) {
  const { error } = await supabaseClient
    .from('transactions_metadata')
    .update({ hidden: false })
    .in('event_id', transactionIds);

  if (error) throw error;
}
