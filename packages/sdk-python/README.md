# CatchFix SDK for Python

Rules: [`specs/010-sdk-python.md`](../../specs/010-sdk-python.md). Install it pinned to a full
commit:

```
catchfix @ git+https://github.com/Tifu0/CatchFix@<commit>#subdirectory=packages/sdk-python
```

```python
import os

from catchfix import CatchFixMiddleware, Client

client = Client(
    endpoint=os.environ.get("CATCHFIX_ENDPOINT"),
    api_key=os.environ.get("CATCHFIX_API_KEY"),
    commit=os.environ.get("RENDER_GIT_COMMIT"),
    environment="production",
    # Only if the host installs the project with `pip install .`: package and source directory.
    installed_packages={"my_package": "src/my_package"},
)
app.add_middleware(CatchFixMiddleware, client=client)
```
