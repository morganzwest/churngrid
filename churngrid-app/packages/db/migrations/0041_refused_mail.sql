-- When the mail server last said for good that it does not take the address of somebody. Nothing once it does again
alter table churngrid.users add column mail_refused_at timestamptz;
