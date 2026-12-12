/* Money rules, in ONE place (audit #20, 12 Dec 2026): which money boxes each category may use.
   Used by the Finance screens (loaded before app.js) and by the server (api/transaction.js,
   api/batch.js), so the screen and the server can never disagree. Add a category here only. */
(function (root) {
  const FIELDS = {
    'Retail Sale': ['cashIn', 'bankIn'],
    'Bank Received': ['bankIn'],
    'Scan / QR Payment': ['bankIn'],
    'Credit Sale': ['creditAmount'],
    'Customer Payment': ['cashIn', 'bankIn'],
    'Supplier Pay': ['cashOut', 'bankOut'],
    'Salary': ['cashOut', 'bankOut'],
    'Wages': ['cashOut', 'bankOut'],
    'Commission': ['cashOut', 'bankOut'],
    'Rent': ['cashOut', 'bankOut'],
    'Gov Tax': ['cashOut', 'bankOut'],
    'Home Expenses': ['cashOut', 'bankOut'],
    'Electricity': ['cashOut', 'bankOut'],
    'Other Expense': ['cashOut', 'bankOut'],
    'Card Fee': ['bankOut'],
    'Collection (to Palladium)': ['cashOut'],
    'Cash to Bank Deposit': ['cashOut', 'bankIn'],
    'Bank to Cash (ATM)': ['cashIn', 'bankOut'],
    'Collection to Bank': ['cashOut', 'bankIn'],
    'Opening Balance': ['cashIn', 'bankIn'],
    'Drawer Float': ['cashIn', 'cashOut'],   // Office Cash -> Palladium drawer: two rows, see api/drawer.js
    'Adjustment': ['cashIn', 'bankIn', 'cashOut', 'bankOut'],
  };
  // Categories that must name a credit customer
  const NEEDS_CUSTOMER = ['Credit Sale', 'Customer Payment'];

  const api = { FIELDS, NEEDS_CUSTOMER };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.MoneyRules = api;
})(typeof window !== 'undefined' ? window : globalThis);
