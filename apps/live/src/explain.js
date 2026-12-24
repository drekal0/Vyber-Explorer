// Plain-language explanations for the errors beginners hit. Each has one next step.

const CHAIN = {
  invokeHostFunctionTrapped: ["The contract stopped with an error", "Check the function name and the values you passed. If the contract returned an error number, look it up in its error list."],
  invokeHostFunctionResourceLimitExceeded: ["The call used more resources than it paid for", "Run the same command again so the CLI can work out fresh limits."],
  invokeHostFunctionInsufficientRefundableFee: ["The fee was too low for the storage this call needs", "Run the command again. If it repeats, add --inclusion-fee 10000."],
  invokeHostFunctionEntryArchived: ["The contract's stored data has been archived", "Restore it with stellar contract restore, or deploy a new copy."],
  invokeHostFunctionMalformed: ["The network could not read this call", "Update the Stellar CLI, rebuild the contract, then deploy again."],
  txBadSeq: ["Two transactions were sent at the same time from one account", "Wait about 5 seconds, then run only one command."],
  txInsufficientBalance: ["The account does not have enough XLM", "Top it up: stellar keys fund alice --network testnet"],
  txNoAccount: ["This account does not exist on testnet yet", "Create it: stellar keys fund alice --network testnet"],
  txTooLate: ["The transaction expired before it was accepted", "Run the command again."],
  txBadAuth: ["The wrong key signed the transaction", "Check that --source-account is the key you joined with, and that you are on testnet."],
  txInsufficientFee: ["The network was busy and the fee was too low", "Run the command again with --inclusion-fee 10000."],
};

/** "Command not found" as worded by bash, zsh, Ubuntu, cmd and PowerShell. */
const missing = (names) => new RegExp(`command not found:\\s*(${names})\\b|(^|[\\s'"\`])(${names})['"\`]?\\s*:?\\s[^\\n]*(command not found|not found|not recognized)|\\b(${names}): (command )?not found`, "im");

const MESSAGES = [
  [/can't find crate for `?(core|std)`?|target may not be installed|wasm32v1-none.*not installed/i, "Rust cannot build for Stellar yet", "Install the build target: rustup target add wasm32v1-none"],
  [/(linker `?(cc|link\.exe)`? not found|link\.exe.*not found)/i, "Your computer is missing a C build tool", "Ubuntu or WSL: sudo apt install build-essential. Windows: install Visual Studio Build Tools with C++. Mac: xcode-select --install"],
  [missing("stellar"), "The Stellar CLI is not installed, or the terminal cannot find it", "Mac, Linux or WSL: curl -fsSL https://github.com/stellar/stellar-cli/raw/main/install.sh | sh. Windows: winget install --id Stellar.StellarCLI. Then open a new terminal. Already installed it? Run: export PATH=\"$PATH:$HOME/.local/bin\". If Ubuntu suggests an apt package, ignore it: that is a different program."],
  [missing("cargo|rustup|rustc"), "Rust is not installed, or the terminal cannot find it", "Mac, Linux or WSL: curl https://sh.rustup.rs -sSf | sh. Windows: use the installer from rustup.rs. Then open a new terminal."],
  [/could not find `?Cargo\.toml/i, "You are in the wrong folder", "Go into the contract folder, then run the command again: cd ~/vyber-workshop/workshop/counter"],
  [/\.wasm.*(no such file|not found|cannot find)|(no such file|cannot find).*\.wasm/i, "The built contract file is not where the command looked", "Check that you are in the contract folder: cd ~/vyber-workshop/workshop/counter. Then run stellar contract build, and deploy again."],
  [/Error\(Contract, ?#(\d+)\)/i, (m) => `The contract refused the call with its own error number ${m[1]}`, "Find that number in the contract's error list. In the workshop counter, 1 means the step must be between 1 and 10."],
  [/Error\(WasmVm, ?MissingValue\)|non-existent contract function|unrecognized subcommand/i, "The contract has no function with that name", "Check the spelling after the two dashes: -- increment --by 3"],
  [/required arguments? (was|were) not provided|missing argument/i, "The command is missing a value", "Compare it with the command on this page, including the part after the two dashes."],
  [/Error\(Auth, ?\w+\)/i, "The contract needed a signature from a different account", "Use --source-account with the key that owns the action."],
  [/Error\(Storage, ?MissingValue\)|contract not found/i, "The contract was not found on this network", "Check the contract id or alias, and that the command says --network testnet."],
  [/Error\(Budget, ?ExceededLimit\)/i, "The contract did too much work in one call", "Look for a loop that never ends or grows with your data."],
  [/account not found|txNoAccount|tx_no_account/i, "This account does not exist on testnet yet", "Create it: stellar keys fund alice --network testnet"],
  [/txBadSeq|tx_bad_seq/i, ...CHAIN.txBadSeq],
  [/insufficient ?balance/i, ...CHAIN.txInsufficientBalance],
  [/(dns error|error sending request|connection (refused|reset|timed out)|timed? ?out|could not resolve host)/i, "Your computer could not reach the network", "Check the wifi, then run the command again. Venue wifi is often the cause."],
];

export const explainFailure = (code) => {
  const e = CHAIN[code];
  return e ? { title: e[0], fix: e[1] } : { title: `The transaction failed (${code})`, fix: "Show the full error to the instructor." };
};

/** Explain a pasted error, or return null when we do not recognise it. */
export function explainMessage(text) {
  for (const [re, title, fix] of MESSAGES) {
    const m = re.exec(text);
    if (m) return { title: typeof title === "function" ? title(m) : title, fix };
  }
  return null;
}

/** People paste whole terminals. Never keep a Stellar secret key. */
export const redact = (text) => text.replace(/\bS[A-Z2-7]{55}\b/g, "[secret key removed]");
