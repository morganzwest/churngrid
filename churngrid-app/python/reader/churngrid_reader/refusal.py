"""Why a file was not read, in words for the person who added it. Never quotes what the file holds."""


class RefusedError(Exception):
    def __init__(self, title: str, text: str) -> None:
        super().__init__(title)
        self.title = title
        self.text = text


def damaged(kind: str = "file") -> RefusedError:
    return RefusedError(
        f"This {kind} is damaged", "It could not be read to the end. Export it again and add the new copy."
    )
