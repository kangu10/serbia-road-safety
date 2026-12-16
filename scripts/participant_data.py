"""The recorded participant categories and their crash-level flags."""

PARTICIPANT_TYPES = {
    'Single-vehicle crash': (1, 'Single vehicle'),
    'Crash involving at least two vehicles, no turning': (2, 'Multiple vehicles, no turning'),
    'Crash involving at least two vehicles, turning or crossing': (4, 'Multiple vehicles, turning or crossing'),
    'Crash involving parked vehicles': (8, 'Parked vehicles'),
    'Crash involving pedestrians': (16, 'Pedestrians'),
}


def participant_mask(labels):
    mask = 0
    for label in (labels or '').splitlines():
        if label in PARTICIPANT_TYPES:
            mask |= PARTICIPANT_TYPES[label][0]
    return mask


def register_participant_mask(connection):
    connection.create_function('participant_mask', 1, participant_mask, deterministic=True)
