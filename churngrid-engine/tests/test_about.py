import json

import churngrid_engine


def test_says_what_it_is_in_the_shared_contract() -> None:
    said = json.loads(churngrid_engine.about().to_json())
    assert said == {
        "contract": 1,
        "name": "churngrid",
        "version": churngrid_engine.VERSION,
        "can": ["windows", "forecast", "compare_methods", "impact", "drift"],
    }
