# 003: Fingerprint

`v1:` followed by the SHA-256, in hexadecimal, of a JSON array of the inputs. JSON keeps the field
boundaries, so `["ab","c"]` and `["a","bc"]` cannot collide.

## Inputs

Always: algorithm version, project, component and error type. Then, by **basis**:

| Basis | When | Adds |
| --- | --- | --- |
| `app` | Some frame is the project's own code | File and function of its first 3 own frames |
| `library` | There are frames, none of them own | File and function of the first 3, and the message |
| `message` | No frames | The masked message |
| `untranslated` | Compiled stack without a source map (012) | The masked message, never the frames |

- Consecutive identical frames count once, so recursion depth does not split a group.
- Line, column, commit, date, page, environment and repeat count never take part: they change without the
  bug changing.
- With `app` the message is left out, because it varies with data.
- Minified file names change on every build, so using them would create a group per deployment.

Why 3 own frames: with 1, every failure that passes through a shared helper falls into one group and
hides the others. With all, each caller of a broken function starts its own repair.

## Translated stacks

A compiled stack counts as translated when at least one own frame was resolved by a source map.
Frames that could not be resolved are then marked `inApp: false`. The result carries the basis, and
005 uses it.

## Versioning

Changing anything here needs a new version prefix. Old groups keep theirs; they are not recomputed.

Stackpit groups by type and normalized message. That does not fit here: it separates one bug into
several groups when the message varies, and masking makes different bugs share a message.
