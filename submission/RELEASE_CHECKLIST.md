# Tally submission checklist

- Compare the [hosted build revision](https://cs113062273-bot.github.io/tally/build-info.json) with the source revision under review. [Repository](https://github.com/cs113062273-bot/tally) · [Hosted app](https://cs113062273-bot.github.io/tally/).
- Build with `npm ci` and `npm run build` from `web`. The hosted training examples include clear fast breathing, a threshold-crossing result, and a motion-rejected recording.
- Use the [desktop release report](../docs/DESKTOP_RELEASE.md) for the current evaluation and [reproduction guide](../docs/REPRODUCING.md) for archived metrics. [Data and licences](../DATA_AND_LICENSES.md) covers public assets and attribution.
- Use the [Devpost draft](DEVPOST.md) for the required Evaluation, benefits and harms, limitations, attribution, AI disclosure and plans for another month. Its evidence links resolve directly on GitHub.
- Devpost requires an end-to-end video of at least 60 seconds. The existing local cut runs 82.4 seconds and shows an earlier build's estimate and manual review, before the general motion check. The hosted **Camera shake** example shows the current behavior. The Devpost video URL is pending.

The submission deadline in Taipei is **5 December 2026 at 12:45 p.m.** [Official rules](https://ai-for-medicine.devpost.com/rules).
