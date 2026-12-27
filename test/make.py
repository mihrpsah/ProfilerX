# Made-up test data, deliberately messy
import random, csv, datetime as dt, os, openpyxl
random.seed(7); os.makedirs('data',exist_ok=True); os.chdir('data')
rows=[]
for i in range(1,5001):
    d=dt.date(2023,1,1)+dt.timedelta(random.randrange(900))
    rows.append([i, f'{random.randrange(100000):05d}', random.choice(['Mumbai','mumbai','Delhi',' Pune','Pune','']), round(random.uniform(-50,9999),2) if random.random()>.1 else '',
      d.strftime('%d/%m/%Y'), random.choice(['Y','N']), random.choice(['A "quoted", value','line one\nline two','plain','N/A','NULL','  ']), '', 'INR', random.randrange(10) if random.random()>.02 else 'abc'])
rows+=rows[:7]
H=['customer_id','pincode','city','amount','order_date','active','remarks','legacy','currency','score']
with open('orders.csv','w',newline='',encoding='utf-8') as f: w=csv.writer(f); w.writerow(H); w.writerows(rows)
with open('pipe.txt','w',newline='\r\n',encoding='cp1252') as f:
    f.write('Extract of customers\n\nid|name|joined|bal\n')
    for i in range(300): f.write(f'C{i:04d}|{random.choice(["José","Zoë","Asha"])}|{random.choice(["2024-01-05","05-Jan-2024"])}|{random.randrange(1000):,}\n')
    f.write('C9999|Short\n\nC9998|x|2024-02-02|5|extra\n')
open('tab16.txt','w',encoding='utf-16').write('a\tb\n1\tनमस्ते\n2\tx\n')
open('empty.csv','w').close()
open('one.txt','w').write('just a line\nanother line\n')
open('open_quote.csv','w').write('a,b\n1,"x\n2,y\n')
wb=openpyxl.Workbook(); ws=wb.active; ws.title='Sales'
ws.append(['Quarterly sales']); ws.append([]); ws.append(['Inv No','Date','Qty','Rate','Paid','Region','Region'])
for i in range(400): ws.append([1000+i, dt.datetime(2024,1,1)+dt.timedelta(days=i%60), i%7 if i%50 else str(i%7), i*1.5, i%2==0, 'West', None])
ws2=wb.create_sheet('Stamps'); ws2.append(['ts','big']);
for i in range(20): ws2.append([dt.datetime(2024,3,1,10,i,5),'1234567890123456%d'%i])
wb.create_sheet('Blank'); wb.save('book.xlsx')
