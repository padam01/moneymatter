/**
 * Write tools the chat does not offer, each with the reason. A tool that is not here and is not a
 * read becomes a capability, and the drift suite then demands its card type.
 */
export const CHAT_EXCLUDED_TOOLS: Readonly<Record<string, string>> = {
  create_attachment_upload_url:
    'Returns an upload credential URL, and the chat cannot upload bytes; the credential would also sit in chat history and in the model context.',
  save_transaction_receipt_items:
    'Receipt line-item mutations require the interactive receipt-items review flow or external MCP clients rather than inline chat proposals.',
  update_product:
    'Product group updates (category, tags, unit, name) are managed in the product-groups settings UI or external MCP clients rather than inline chat proposals.',
  update_receipt_item:
    'Individual receipt item reassignments and price/discount edits are managed in the receipt-items UI or external MCP clients rather than inline chat proposals.',
  rename_brand:
    'Bulk brand renames across receipt items and aliases are managed in the brand manager UI or external MCP clients rather than inline chat proposals.',
  merge_brands:
    'Bulk brand merges across receipt items and aliases are managed in the brand manager UI or external MCP clients rather than inline chat proposals.',
  seed_receipt_categories:
    'Bulk creation of preset receipt categories and product tags is run from receipt-items settings or external MCP clients rather than inline chat proposals.',
  sync_receipt_transaction:
    'Syncing a transaction category, splits, and tags from its receipt items is triggered from the receipt-items flow or external MCP clients.',
  sync_all_receipt_transactions:
    'Batch syncing categories, splits, and tags across all receipt transactions is run from receipt-items settings or external MCP clients.',
  merge_products:
    'Merging product groups and moving aliases/tags is managed in the product-groups UI or external MCP clients rather than inline chat proposals.',
  delete_product:
    'Deleting unused product groups is managed in the product-groups UI or external MCP clients rather than inline chat proposals.',
  delete_product_alias:
    'Deleting product aliases is managed in the product-groups UI or external MCP clients rather than inline chat proposals.',
  create_custom_security:
    'Creating custom securities with manual pricing is managed in custom-investments settings or external MCP clients rather than inline chat proposals.',
  set_custom_security_prices:
    'Setting manual price history for custom securities is managed in custom-investments settings or external MCP clients rather than inline chat proposals.',
};

/**
 * Write tools whose card shows the validated arguments without a computed preview. Explicit, so a
 * new tool cannot land here silently: the drift suite requires this list to equal the tools whose
 * policy declares no resolver. A red tool is never in it.
 */
export const CHAT_ARGS_ONLY_TOOLS: readonly string[] = [
  'create_account',
  'create_transaction',
  'link_refund',
  'unlink_refund',
  'link_transfer',
  'unlink_transfer',
  'dismiss_transfer_suggestion',
  'keep_pending_as_booked',
  'create_category',
  'create_tag',
  'assign_tags_to_transaction',
  'remove_tags_from_transaction',
  'create_tag_reminder',
  'create_payee',
  'unignore_payee_name',
  'create_payee_alias',
  'create_tracker',
  'add_transactions_to_tracker',
  'remove_transactions_from_tracker',
  'create_tracker_line',
  'accept_tracker_suggestions',
  'reject_tracker_suggestions',
  'create_holding',
  'create_portfolio',
  'restore_portfolio',
  'create_investment_transaction',
  'link_transaction_to_portfolio',
  'unlink_transaction_from_portfolio',
  'transfer_account_to_portfolio',
  'transfer_portfolio_to_account',
  'create_portfolio_cash_transaction',
  'transfer_between_portfolios',
  'exchange_portfolio_currency',
  'create_transaction_group',
  'add_transactions_to_group',
  'remove_transactions_from_group',
  'create_recurring_payment',
  'detect_recurring_payment_candidates',
  'dismiss_recurring_payment_candidate',
  'accept_recurring_payment_candidate',
  'pay_recurring_payment_period',
  'skip_recurring_payment_period',
  'unlink_recurring_payment_period_transaction',
  'create_transaction_automation',
  'reorder_transaction_automations',
  'create_transaction_template',
  'create_venture_platform',
  'create_venture_deal',
  'create_venture_event',
  'link_transactions_to_venture_event',
  'replace_venture_event_links',
  'set_exchange_rates',
  'add_user_currencies',
  'create_loan',
  'add_loan_note',
  'link_loan_payments',
  'unlink_loan_payment',
  'create_vehicle',
  'create_budget_plan',
  'restore_budget_plan',
  'create_budget_plan_group',
  'create_budget_plan_line',
  'add_suggested_budget_plan_lines',
  'snooze_budget_plan_line_goal',
  'create_custom_currency',
  'test_currency_rate_source',
];
