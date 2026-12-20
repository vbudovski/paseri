import * as p from '@paseri/paseri';
import type { SchemaDefinition } from './_definition.ts';

const definitions: readonly SchemaDefinition[] = [
    {
        group: 'temporal',
        name: 'booking',
        matrix: 'extra-keys',
        schema: () =>
            p
                .object({
                    bookedAt: p.date(),
                    confirmedAt: p.instant(),
                    checkIn: p.plainDate(),
                    checkInFrom: p.plainTime(),
                    checkOut: p.plainDateTime(),
                    stay: p.duration(),
                    guestBirthday: p.plainMonthDay(),
                    cardExpiry: p.plainYearMonth(),
                    flightArrival: p.zonedDateTime(),
                })
                .strip(),
        inputs: {
            valid: {
                bookedAt: new Date('2026-12-01T10:15:00Z'),
                confirmedAt: Temporal.Instant.from('2026-12-01T10:16:30Z'),
                checkIn: Temporal.PlainDate.from('2026-12-20'),
                checkInFrom: Temporal.PlainTime.from('14:00'),
                checkOut: Temporal.PlainDateTime.from('2026-12-23T10:00'),
                stay: Temporal.Duration.from('P3D'),
                guestBirthday: Temporal.PlainMonthDay.from('12-10'),
                cardExpiry: Temporal.PlainYearMonth.from('2028-07'),
                flightArrival: Temporal.ZonedDateTime.from('2026-12-20T11:45:00+11:00[Australia/Sydney]'),
            },
            extraKeys: {
                bookedAt: new Date('2026-12-01T10:15:00Z'),
                confirmedAt: Temporal.Instant.from('2026-12-01T10:16:30Z'),
                checkIn: Temporal.PlainDate.from('2026-12-20'),
                checkInFrom: Temporal.PlainTime.from('14:00'),
                checkOut: Temporal.PlainDateTime.from('2026-12-23T10:00'),
                stay: Temporal.Duration.from('P3D'),
                guestBirthday: Temporal.PlainMonthDay.from('12-10'),
                cardExpiry: Temporal.PlainYearMonth.from('2028-07'),
                flightArrival: Temporal.ZonedDateTime.from('2026-12-20T11:45:00+11:00[Australia/Sydney]'),
                roomNumber: '1204',
            },
            invalid: {
                bookedAt: new Date('2026-12-01T10:15:00Z'),
                confirmedAt: Temporal.Instant.from('2026-12-01T10:16:30Z'),
                checkIn: Temporal.PlainDate.from('2026-12-20'),
                checkInFrom: Temporal.PlainTime.from('14:00'),
                checkOut: Temporal.PlainDateTime.from('2026-12-23T10:00'),
                stay: Temporal.Duration.from('P3D'),
                guestBirthday: Temporal.PlainMonthDay.from('12-10'),
                cardExpiry: Temporal.PlainYearMonth.from('2028-07'),
                flightArrival: '2026-12-20T11:45:00+11:00[Australia/Sydney]',
            },
        },
        representative: ['runtime/safeParse/valid', 'compiled/safeParse/valid'],
        includeIsAndStandard: true,
    },
];

export { definitions };
