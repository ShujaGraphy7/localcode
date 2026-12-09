# Learn mode: an AI tutor for students

Most AI coding tools write the answer for you. That's quick, but you don't learn much, and many courses don't allow AI-written assignments. In **Learn mode**, LocalCode acts as a tutor instead:

- It asks **guiding questions** and gives **hints** first.
- It explains **errors step by step**: what the message means, where to look, how to find the cause.
- Code examples are short (a few lines) and show the idea, not your finished solution.
- Each answer ends with a small **"Try this next"** step.
- It **does not edit your files or run commands**. It can still read and search your project to understand your question. Inline edit (`Cmd/Ctrl+K`) points you to the chat instead of writing the code.

## Turn it on

- In the setup guide (**LocalCode: Set Up LocalCode**), choose **Learn mode** in the "How you want help" step, or
- run **LocalCode: Toggle Learn Mode**, or
- for a single question, type `/learn` before it in chat: `/learn why does my loop never stop?`

The status bar shows `$(mortar-board)` while Learn mode is on.

## Explanations in your language

Learn mode works well with **explanation language**: choose Urdu, Hindi, Bengali, Arabic, Spanish or another language during setup or with the `localcode.explanationLanguage` setting. Explanations are written in that language, while code, names and error messages stay in English, so you still learn the words you'll see in real projects. Larger models write other languages better.

## Your progress

LocalCode notes which concepts each Learn-mode answer practiced (for example *loops*, *null checks*, *recursion*). Run **LocalCode: Show Learning Progress** to see them, with how often and when you last practiced each one. This list stays on your computer.

## For teachers

- **Full solutions.** By default a student who explicitly asks for the full solution gets it. To prevent this, set `localcode.learnMode.allowSolutions` to `false`; LocalCode then keeps giving hints and explains that solutions are turned off.
- **Lab setup.** Settings can be pre-set in the user settings of lab computers (`localcode.learnMode.enabled: true`, `localcode.learnMode.allowSolutions: false`).
- **Shared models.** One stronger lab computer can share its models with all student laptops; see [Classroom sharing](classroom.md).
- Learn mode guides the model with instructions. Small models sometimes still give away too much; larger models follow the tutor rules more reliably.
