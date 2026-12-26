"""Apart from `work`, which runs as the main program. An error defined there would exist twice and never match."""


class CannotDoError(Exception):
    """Trying again will not fix it. The message is for the person who asked, and never quotes a row."""
