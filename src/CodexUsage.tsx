import { useState } from "react";
import type { CodexAccount, CodexSpeed, UsageDay } from "./tokenmaxxing-types";

const number = new Intl.NumberFormat("en-US");
const currency = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const percent = new Intl.NumberFormat("en-US", { style: "percent", maximumFractionDigits: 1 });
const speedName: Record<CodexSpeed, string> = {
  standard: "Standard", fast: "Fast", ultrafast: "Ultrafast", flex: "Flex", batch: "Batch", unknown: "Unreported",
};

function modelName(model: string) {
  if (model === "other") return "Other models";
  return model.replace(/^gpt-(\d+(?:\.\d+)*)(?:-(astra|sol|terra|luna))?$/,
    (_, version: string, family?: string) => `GPT-${version}${family ? ` ${family[0].toUpperCase()}${family.slice(1)}` : ""}`);
}

export default function CodexUsage({ account, daily }: { account?: CodexAccount; daily: UsageDay[] }) {
  const [selected, setSelected] = useState<string>();
  const dates = [...new Set([
    ...(account?.modelActivity?.map((day) => day.date) ?? []),
    ...daily.filter((day) => day.codexModels?.length).map((day) => day.date),
  ])].sort().reverse();
  const day = selected && dates.includes(selected) ? selected : dates[0];
  const activity = account?.modelActivity?.find((entry) => entry.date === day)?.models;
  const recorded = daily.find((entry) => entry.date === day)?.codexModels;

  if (!account && !day) return null;
  return <section className="tm-codex-account" id="codex-account" aria-labelledby="tm-codex-account-title">
    <div>
      <h2 id="tm-codex-account-title">Codex account activity</h2>
      <p>OpenAI reports account activity across local and cloud sessions. Model and speed shares describe relative activity. The ledger prices usage with recorded token counts.</p>
    </div>
    {account && <div>
      <strong>{number.format(account.totalTokens)} tokens</strong>
      <p>Reported from <time dateTime={account.daily[0].date}>{account.daily[0].date}</time> through <time dateTime={account.daily.at(-1)?.date}>{account.daily.at(-1)?.date}</time>.</p>
      <details>
        <summary>Daily account tokens</summary>
        <div className="tm-codex-scroll" role="region" aria-label="Daily Codex token history" tabIndex={0}><table>
          <thead><tr><th scope="col">Provider date</th><th scope="col">Tokens</th></tr></thead>
          <tbody>{account.daily.toReversed().map(({ date, tokens }) => <tr key={date}><th scope="row"><time dateTime={date}>{date}</time></th><td>{number.format(tokens)}</td></tr>)}</tbody>
        </table></div>
      </details>
    </div>}
    {day && <div className="tm-codex-breakdown">
      <div className="tm-codex-heading">
        <h3>Models & speeds</h3>
        <label>Date <select value={day} onChange={(event) => setSelected(event.target.value)}>
          {dates.map((date) => <option key={date}>{date}</option>)}
        </select></label>
      </div>
      <div className="tm-codex-model-tables">
        <div>
          <h4>OpenAI account activity</h4>
          <p>Relative usage by model and speed on the provider’s date. Ultra reasoning is a separate setting.</p>
          {activity?.length ? <table aria-label="Codex account model and speed shares">
            <thead><tr><th scope="col">Model</th><th scope="col">Speed</th><th scope="col">Share</th></tr></thead>
            <tbody>{activity.map(({ model, speed, share }) => <tr key={`${model}:${speed}`}>
              <th scope="row">{modelName(model)}</th><td>{speedName[speed]}</td><td>{share < 0.1 ? "<0.1%" : percent.format(share / 100)}</td>
            </tr>)}</tbody>
          </table> : <p>No account model breakdown available for this date.</p>}
        </div>
        <div>
          <h4>Codex usage recorded on this Mac</h4>
          <p>Token counts and estimated API value, grouped by Pacific date. Ultra is priced as Max reasoning. Reasoning tokens are already included in output. Recorded Fast usage uses OpenAI’s Fast rates.</p>
          {recorded?.length ? <table aria-label="Recorded Codex model usage">
            <thead><tr><th scope="col">Model & speed</th><th scope="col">Tokens</th><th scope="col">API value</th></tr></thead>
            <tbody>{recorded.map(({ model, tokens, estimatedCost, speeds }) =>
              <tr key={model}>
                <th scope="row">{modelName(model)}{speeds.length > 0 && <ul className="tm-codex-model-speeds">
                  {speeds.filter((tier) => tier.tokens > 0).map((tier) => <li key={tier.speed}>{speedName[tier.speed]} · {number.format(tier.tokens)}</li>)}
                </ul>}</th>
                <td>{number.format(tokens)}</td><td>{currency.format(estimatedCost)}</td>
              </tr>)}</tbody>
          </table> : <p>No priced model breakdown available from the Mac on this date.</p>}
        </div>
      </div>
    </div>}
  </section>;
}
