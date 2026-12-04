# Tally submission checklist

- Use [`216c82f`](https://github.com/cs113062273-bot/tally/commit/216c82f209f6eb37f8a5f89aaf63046a99538deb) as the reviewed product baseline. [Repository](https://github.com/cs113062273-bot/tally) · [Hosted app](https://cs113062273-bot.github.io/tally/).
- Build with `npm ci` and `npm run build` from `web`. The hosted training examples include clear fast breathing, a threshold-crossing result, and a motion-rejected recording.
- Use the [reproduction guide](../docs/REPRODUCING.md) for archived metrics, the [motion check report](../results/motion_guard/README.md) for the live release's motion policy, and [data and licences](../DATA_AND_LICENSES.md) for public assets and attribution.
- Use the [Devpost draft](DEVPOST.md) for the required Evaluation, benefits and harms, limitations, attribution, AI disclosure and plans for another month. Its evidence links resolve directly on GitHub.
- Devpost requires an end-to-end video of at least 60 seconds. The existing local cut runs 82.4 seconds and shows an earlier build's estimate and manual review, before the general motion check. The hosted **Camera shake** example shows the current behavior. The Devpost video URL is pending.

The submission deadline in Taipei is **5 December 2026 at 12:45 p.m.** [Official rules](https://ai-for-medicine.devpost.com/rules).
